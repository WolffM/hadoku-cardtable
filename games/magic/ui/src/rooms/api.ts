/*
 * The rooms API, from the browser's side.
 *
 * The shape is `@hadoku/shared`'s `RoomBodySchema`, the same one the server
 * builds its answers as, and every response is parsed through it rather than
 * cast: a body that is not a room is dropped from the list, and a field it
 * lacks reads as the default that schema states.
 *
 * ## One answer for "wrong password" and "no such room"
 *
 * The server returns the same response for both, on purpose — a different
 * 404-vs-403 would tell an enumerator which rooms exist. This client keeps that
 * property: a join refused with either status is `refused`, and nothing
 * downstream can tell which it was.
 *
 * ## Readiness is the ROOM's, and a draft is what it starts (w23)
 *
 * A draft is a room: `RoomMember.ready`, which every member has to set before
 * the draft is dealt, and `RoomView.draftStartedAt`, which is null for the
 * whole lobby phase and an ISO string once the server has dealt the pod. A
 * restart mid-draft puts the room back in its lobby, and the room screen says
 * so in words.
 *
 * ## The pool is the ROOM's, and only the leader moves it (w25)
 *
 * `RoomView.format` is a `TableFormat.id` and the table's rules for BOTH seats;
 * it used to be per-seat, sent with each player's deck. `setFormat` is the
 * leader's setter — `PATCH /api/rooms/:id` with `{ format }`, the same route and
 * allow-list that carries `{ gameType }` — and a non-leader gets the server's
 * own refusal rather than a control that does nothing.
 *
 * `RoomView.you` is caller-scoped: `leader` is the only thing that can tell a
 * browser it owns the table's settings.
 */

import {
  RoomBodySchema,
  CubeArtsSchema,
  CubeListingSchema,
  CubePrimerSchema,
  DraftCardSchema,
  DraftPresetSchema,
  PoolVerdictSchema,
  SetSummarySchema,
  type ChallengeCreateBody,
  type ChallengeEvent,
  type ClientMode,
  type CubeListing,
  type CubePrimer,
  type ImportCubeBody,
  type DraftCard,
  type DraftPlan,
  type DraftPreset,
  type GameType,
  type PoolKey,
  type PoolVerdict,
  type RoomBody,
  type RoomMode,
  type RoomSettings,
  type Ruleset,
  type SetSummary,
} from '@hadoku/shared';

import { apiBase, appBase, bodyOf, forgetRead, getJson, isRecord, pageFetch, readOnce, sendJson, serverMessage, type Fetch } from '@hadoku/game-ui/http.ts';
import { roomCoreClient } from '@hadoku/game-ui/rooms/room-core-client.ts';
import { clearJoined, markJoined } from './joined.ts';

export type { ClientMode, Fetch, GameType, RoomSettings };
export type { RoomMember, RoomYou } from '@hadoku/shared';

/** A room as the caller is told it: the public view plus their own row (`you`). */
export type RoomView = RoomBody;


/** The types the create form offers, as the operator named them (2026-10-21). The wire ids stay. */
export const GAME_TYPES: readonly { value: GameType; label: string }[] = [
  { value: 'constructed-1v1', label: 'Constructed' },
  { value: 'draft', label: 'Draft' },
];

export function gameTypeLabel(gameType: string): string {
  return GAME_TYPES.find((t) => t.value === gameType)?.label ?? gameType;
}

/** The mode in two or three words, for a list row or a header. */
export function clientModeLabel(mode: ClientMode): string {
  return mode === 'streamed' ? 'streamed Forge' : 'our table';
}

/**
 * Where one seat's stream lives: the server's room-keyed stream route.
 *
 * One expression, in one file, on purpose — the path shape is a contract with
 * the server's `stream/` module and repointing it must stay a one-line edit.
 * `base` is the app's deploy prefix (`/cardtable/`), so this is same-origin by
 * construction and no host is ever written down here.
 */
export function streamRoot(roomId: string, seat: number, base: string = appBase()): string {
  const prefix = base === '' ? '/' : base;
  const root = prefix.endsWith('/') ? prefix : `${prefix}/`;
  return `${root}stream/${encodeURIComponent(roomId)}/${seat}/`;
}

/**
 * The page a seat actually shows, and probes.
 *
 * **Not the seat's root.** websockify answers `/` with its own DIRECTORY
 * LISTING — `vnc.html`, `vnc_lite.html`, a few folders — which is a 200 with no
 * noVNC in it. A seat pointed at the root therefore framed a file listing and
 * probed as unreachable forever, so every streamed room sat on "waiting for the
 * stream" with a perfectly healthy container behind it. Found by
 * `e2e/streamed-live.spec.ts` on 2026-09-24, the first time anything drove a
 * real container.
 *
 * `path` tells noVNC where its websocket lives, RELATIVE to the origin and
 * with no leading slash, because we are served under a base prefix. This is
 * the same shape the static bench's links use, and they work.
 *
 * `autoconnect` so a player sees Forge rather than a Connect button;
 * `resize=scale` so the 1280x800 desktop fits the seat it is drawn in.
 */
export function streamPath(roomId: string, seat: number, base: string = appBase()): string {
  const root = streamRoot(roomId, seat, base);
  const socket = `${root}websockify`.replace(/^\//, '');
  return `${root}vnc.html?path=${encodeURIComponent(socket)}&autoconnect=true&resize=scale`;
}

/**
 * A string that appears in noVNC's page and in nothing this app serves.
 *
 * The reachability probe below needs POSITIVE evidence, because a 200 proves
 * nothing here: with no containers the server's SPA fallback answers every
 * `/stream/**` path with our own `index.html` and HTTP 200, so `res.ok` is
 * true for a stream that does not exist — and a frame on it renders this app
 * inside itself. Asking "does this look like noVNC" is false for our page,
 * false for an error page and false for no answer at all, and each of those
 * gets the stated waiting state instead of a frame that lies.
 */
export const STREAM_MARK = 'noVNC';

/** True only when the seat's page really is the stream's. Never throws. */
export async function streamReachable(url: string, fetchImpl: Fetch = (i, init) => fetch(i, init)): Promise<boolean> {
  let res: Response;
  try {
    res = await fetchImpl(url, { credentials: 'same-origin' });
  } catch {
    // Not reachable IS the answer this returns; there is nothing being
    // swallowed here, and the caller renders the waiting state either way.
    return false;
  }
  if (!res.ok) return false;
  try {
    return (await res.text()).includes(STREAM_MARK);
  } catch {
    return false;
  }
}

/** A RoomView, or null when the body is not one. */
export function parseRoomView(v: unknown): RoomView | null {
  const parsed = RoomBodySchema.safeParse(v);
  return parsed.success ? parsed.data : null;
}

export type JoinOutcome =
  | { ok: true; room: RoomView }
  /** Wrong password OR no such room — deliberately one case. */
  | { ok: false; reason: 'refused' }
  | { ok: false; reason: 'rate-limited' }
  | { ok: false; reason: 'error'; message: string };

export type CreateOutcome = { ok: true; room: RoomView } | { ok: false; message: string };

/**
 * A room the server changed, or the sentence it refused with.
 *
 * One shape for both writes, because a person reading the screen needs the same
 * thing from either: the room as it now is, or words. The refusal is the
 * server's own — `start` answers 409 with a sentence for "this room does not
 * play draft" and for "somebody is not ready" — so nothing here paraphrases it.
 */
export type RoomOutcome = { ok: true; room: RoomView } | { ok: false; message: string };

export interface CreateRequest {
  name: string;
  gameType: GameType;
  /**
   * Always sent, never inferred. The create form no longer offers a choice
   * (2026-10-10) and always sends `builtin`; the API still takes `streamed`.
   */
  clientMode: ClientMode;
  /** Omitted from the body when empty: an empty string is not a password. */
  password?: string;
  /** A constructed room's mode, chosen at create. Omitted: the leader chooses it in the room. */
  mode?: RoomMode;
  /** Friends only: the room's own tier floor. Omitted: anyone at the app's floor. */
  minTier?: 'friend';
}

/** A create's fields as the server takes them, name aside: an event's room sends the same (`../front/events.ts`). */
export function createRoomFields(req: Omit<CreateRequest, 'name'>): Record<string, unknown> {
  return {
    gameType: req.gameType,
    clientMode: req.clientMode,
    ...(req.password !== undefined && req.password !== '' ? { password: req.password } : {}),
    ...(req.minTier === undefined ? {} : { minTier: req.minTier }),
    ...req.mode,
  };
}

/**
 * `GET /api/rooms`'s own pick of a room with something going on (`games/magic/server/src/play/featured.ts`),
 * sent alongside the list so the front page's banner never needs a second route. `null` when nothing
 * is live, or the chosen match's room is not in THIS caller's list (a testing room, hidden from them).
 */
export interface FeaturedPick {
  matchId: string;
  roomId: string;
}

/** A `FeaturedPick`, or `null` for anything that is not one — never thrown: a bad pick costs a quiet banner, not a list. */
function parseFeatured(v: unknown): FeaturedPick | null {
  if (!isRecord(v)) return null;
  const { matchId, roomId } = v;
  return typeof matchId === 'string' && typeof roomId === 'string' ? { matchId, roomId } : null;
}

export interface RoomsClient {
  /** Throws with a sentence a person can read when the list cannot be loaded. `featured` is the front page's live pick, `null` when nothing qualifies. */
  list(): Promise<{ rooms: RoomView[]; featured: FeaturedPick | null }>;
  /**
   * One room: `null` when the server answers its usual 404 (no such room, or
   * one it will not admit to), and a thrown sentence for anything else — a
   * reachability problem is not the same fact as "there is no such room".
   */
  get(roomId: string): Promise<RoomView | null>;
  create(req: CreateRequest): Promise<CreateOutcome>;
  /** The catalogued Challenges (`GET /api/rooms/challenges`). Throws a sentence when they cannot be read. */
  challenges(): Promise<ChallengeEvent[]>;
  /**
   * The external games this caller may make a room of (`GET /api/external-games`), named as each
   * game's own manifest names it. Throws a sentence when they cannot be read.
   */
  externalGames(): Promise<Array<{ id: string; label: string }>>;
  /** A new Challenge room, the caller in `player`'s seat. */
  createChallenge(req: ChallengeCreateBody): Promise<CreateOutcome>;
  join(roomId: string, password?: string): Promise<JoinOutcome>;
  /** Your own readiness in this room. The server resolves who you are. */
  ready(roomId: string, ready: boolean): Promise<RoomOutcome>;
  /**
   * Step out of a room (R16): removed from `members`, your ready flag and deck
   * hold gone with you. If you were the leader, leadership passes to whoever
   * remains and joined earliest — the server's ruling, not a choice made here.
   *
   * This is the result screen's "Main menu" button: leave, then go to the
   * lobby list. "Rematch" never calls this — it stays a member and readies at
   * the room's table. Mid-tournament the server refuses it, so Main menu only
   * goes home; `drop` is the room's own confirmed "Leave tournament".
   */
  leave(roomId: string, opts?: { drop?: boolean }): Promise<RoomOutcome>;
  /** The owner ends the room for everyone: its games stop and it leaves the list. */
  close(roomId: string): Promise<{ ok: true } | { ok: false; message: string }>;
  /** An admin resets a seeded testing room from the list: it closes, and the server seeds it fresh. */
  reset(roomId: string): Promise<{ ok: true } | { ok: false; message: string }>;
  /**
   * Set the table's pool. The LEADER's call: anyone else gets the server's
   * `only the room leader…` refusal, in its own words, and the screen does not
   * offer the control in the first place.
   *
   * `PATCH /api/rooms/:id`, the same route and the same allow-list that carries
   * `{ gameType }` — so `{ format }` is the whole body, and a field that is not
   * on the list is a 400 rather than a write nobody notices.
   */
  setFormat(roomId: string, format: string): Promise<RoomOutcome>;
  /** Change some of the room's settings. The LEADER's call, through the same PATCH as `setFormat`. */
  setSettings(roomId: string, settings: Partial<RoomSettings>): Promise<RoomOutcome>;
  /**
   * Choose a constructed room's mode and its options. The LEADER's call, through
   * the same PATCH as `setFormat`; refused once a seated player is ready.
   */
  setRoomMode(roomId: string, mode: RoomMode): Promise<RoomOutcome>;
  /** Make the room Constructed or Draft. The LEADER's call, through the same PATCH, under the mode's lock. */
  setGameType(roomId: string, gameType: GameType): Promise<RoomOutcome>;
  /**
   * Deal the draft. Any member may ask — like constructed, where either browser
   * may start the match and the server answers one start to both — and asking
   * twice is not an error: a room whose draft has already started answers with
   * its view.
   */
  start(roomId: string): Promise<RoomOutcome>;
  /**
   * Set a draft room's pool — the LEADER's call, lobby phase only
   * (`PUT /api/rooms/:id/pod/plan`, wave 73 §A's contract).
   *
   * The server runs the verdict before accepting: a refusal is a 409 carrying
   * the verdict that failed it, and the room's plan is left exactly as it
   * was — this is the one write whose failure body is meaningful beyond a
   * sentence, so it gets its own outcome type rather than `RoomOutcome`.
   */
  setPlan(roomId: string, plan: DraftPlan): Promise<SetPlanOutcome>;
}

/**
 * `RoomsClient.setPlan`'s own outcome: a refusal carries the verdict that
 * failed it (`null` only when the server's refusal body itself did not parse —
 * a reachability problem, not a verdict), so the picker can show the
 * unplayable/missing names without a second round trip.
 */
export type SetPlanOutcome = { ok: true; room: RoomView } | { ok: false; message: string; verdict: PoolVerdict | null };

/** A 409 refusal's own body — `{ verdict }`, per the contract. `null` for anything else. */
function refusalVerdict(body: unknown): PoolVerdict | null {
  if (!isRecord(body)) return null;
  const parsed = PoolVerdictSchema.safeParse(body.verdict);
  return parsed.success ? parsed.data : null;
}

/**
 * The match screen's one room call: which room started this match. Its route
 * carries only the match id, and the result screen readies at that room's
 * table for a Rematch. The server remembers a room's recent matches past their
 * end and past a restart, so a reload on a finished match still finds it;
 * `null` is the server's 404 (not a room match, or not your room).
 */
export interface RoomOfMatchClient {
  roomOfMatch(matchId: string): Promise<RoomView | null>;
}

type RoomListListener = (rooms: readonly RoomView[]) => void;

const roomListListeners = new Set<RoomListListener>();
let lastRoomList: readonly RoomView[] | null = null;

/**
 * Every room list this page reads, as it lands — for a reader that wants the list without reading
 * it again. The front page's wildcard card follows this rather than the feed: a second follower
 * made a second read on every ping, refresh and fallback (`e2e/aa-polling.spec.ts`'s budget). Called
 * at once with the newest list when there is one. Returns the stop.
 */
export function onRoomList(listener: RoomListListener): () => void {
  roomListListeners.add(listener);
  if (lastRoomList !== null) listener(lastRoomList);
  return () => roomListListeners.delete(listener);
}

export function roomsClient(
  fetchImpl: Fetch = (i, init) => fetch(i, init),
  base: string = apiBase(),
): RoomsClient & RoomOfMatchClient {
  // game-ui's client for room-core's routes, reading Magic's room body; Magic's own routes below
  // ride its `write` and `read`, so every refusal reads the same way.
  const core = roomCoreClient({ parse: parseRoomView, fetch: fetchImpl, base });
  const room = (roomId: string, path = ''): string => `/${encodeURIComponent(roomId)}${path}`;

  return {
    async list() {
      const { rooms, body } = await core.list();
      lastRoomList = rooms;
      for (const listener of roomListListeners) listener(rooms);
      return { rooms, featured: parseFeatured(body.featured) };
    },

    get: (roomId) => core.get(roomId),
    roomOfMatch: (matchId) => core.read(`/of-match/${encodeURIComponent(matchId)}`),

    // Every create, join and leave goes through here, so this is where `rooms/joined.ts` learns of
    // them: a caller that navigates into the room afterwards finds it marked on the room route's
    // first render, and the chat (App.tsx's gate) never wraps the lobby late and remounts it.
    async create(req) {
      const outcome = await core.create({ name: req.name, ...createRoomFields(req) });
      if (outcome.ok) markJoined(outcome.room.id);
      return outcome;
    },

    async challenges() {
      let res: Response;
      try {
        res = await getJson(`${base}rooms/challenges`, fetchImpl);
      } catch {
        throw new Error('Could not reach the server.');
      }
      const body = await bodyOf(res);
      if (!res.ok) throw new Error(`Could not load the Challenges: ${serverMessage(body, res.status)}.`);
      if (!isRecord(body) || !Array.isArray(body.challenges)) throw new Error('Could not load the Challenges: the server sent something that is not a list.');
      return body.challenges as ChallengeEvent[];
    },

    async externalGames() {
      let res: Response;
      try {
        res = await getJson(`${base}external-games`, fetchImpl);
      } catch {
        throw new Error('Could not reach the server.');
      }
      const body = await bodyOf(res);
      if (!res.ok) throw new Error(`Could not load the games: ${serverMessage(body, res.status)}.`);
      const games = isRecord(body) && Array.isArray(body.games) ? body.games : null;
      if (games === null || !games.every((g) => isRecord(g) && typeof g.id === 'string' && typeof g.label === 'string')) {
        throw new Error('Could not load the games: the server sent something that is not a list of games.');
      }
      return games.map((g) => ({ id: g.id as string, label: g.label as string }));
    },

    async createChallenge(req) {
      const outcome = await core.write('/challenge', req, 'Could not create the room');
      if (outcome.ok) markJoined(outcome.room.id);
      return outcome;
    },

    async join(roomId, password) {
      const outcome = await core.join(roomId, password);
      if (outcome.ok) markJoined(roomId);
      return outcome;
    },

    ready: (roomId, ready) => core.ready(roomId, ready),

    async leave(roomId, opts) {
      const outcome = await core.leave(roomId, opts);
      if (outcome.ok) clearJoined(roomId);
      return outcome;
    },

    close: (roomId) => core.close(roomId),
    reset: (roomId) => core.reset(roomId),
    setFormat: (roomId, format) => core.write(room(roomId), { format }, 'Could not change the pool', 'PATCH'),
    setSettings: (roomId, settings) => core.write(room(roomId), { settings }, 'Could not change the room settings', 'PATCH'),
    setRoomMode: (roomId, mode) => core.write(room(roomId), mode, 'Could not change the room mode', 'PATCH'),
    setGameType: (roomId, gameType) => core.write(room(roomId), { gameType }, 'Could not change the game type', 'PATCH'),
    start: (roomId) => core.write(room(roomId, '/start'), {}, 'Could not start the draft'),

    async setPlan(roomId, plan) {
      let res: Response;
      try {
        res = await sendJson(`${base}rooms${room(roomId, '/pod/plan')}`, 'PUT', { plan }, fetchImpl);
      } catch {
        return { ok: false, message: 'Could not reach the server.', verdict: null };
      }
      const body = await bodyOf(res);
      if (res.status === 409) {
        return { ok: false, message: 'That pool is not Forge-playable.', verdict: refusalVerdict(body) };
      }
      if (!res.ok) return { ok: false, message: `Could not set the pool: ${serverMessage(body, res.status)}.`, verdict: null };
      const parsed = parseRoomView(body);
      if (parsed === null) return { ok: false, message: 'The server answered with something that is not a room.', verdict: null };
      return { ok: true, room: parsed };
    },
  };
}

/* ── pools: the cube picker's own list (C's routes, wave 73 §C) ────────── */

/**
 * `GET/POST/DELETE /api/pools/cubes…` — C's own store, mounted by A's
 * `index.ts`. Not room-scoped (a cube is shared across every room), so this
 * is its own client rather than a method on `RoomsClient`; it lives beside it
 * because the wire surface is small and the picker is this wave's only
 * caller.
 */
export interface PoolsClient {
  /** Imported first (newest first), then the shortlist, in file order — the server's own order, kept. */
  listCubes(): Promise<CubeListing[]>;
  /** A Cube Cobra link, or a named card list; a Cube Cobra cube's answer carries its primer, never stored. */
  importCube(source: ImportCubeBody): Promise<CubeImport>;
  refreshCube(id: string): Promise<CubeImport>;
  /** `PUT /api/pools/cubes/:id/ruleset`: the importer's or an admin's; anyone else's is refused. */
  setCubeRuleset(id: string, ruleset: Ruleset | null): Promise<{ ok: true; cube: CubeListing } | { ok: false; message: string }>;
  /** 403 (not the importer) and 400 (a shortlist cube) both read as a plain refusal — the picker never offers the control to anyone else. */
  deleteCube(id: string): Promise<{ ok: true } | { ok: false; message: string }>;
  /**
   * A cube's own cards, for warming its art before the deal
   * (`GET /api/pools/cubes/:id/cards`, lane C's follow-up). `null` for an id
   * the server does not know (404) — never thrown: a cube that disappeared
   * between the room's plan and this call costs a warm-up, not a screen.
   * Read once for the page (`readOnce`), and again after this page refreshes,
   * re-imports or deletes the cube.
   */
  cubeCards(id: string): Promise<DraftCard[] | null>;
  /** `GET /api/pools/cubes/:id/arts?n=`: `n` of its cards' art ids, drawn by the server; `null` on any failure. */
  cubeArts(id: string, n: number): Promise<string[] | null>;
  /**
   * Every set Forge has a draft booster template for (ruling 8), newest
   * first — `GET /api/pools/sets` (wave 74 §E). `verdict` is cached-only; this
   * never triggers a check.
   */
  listSets(): Promise<SetSummary[]>;
  /** Named custom plans, shared with the group (wave 74 §G). `GET /api/pools/presets`. */
  listPresets(): Promise<DraftPreset[]>;
  /** `POST /api/pools/presets`. The caller is the server's own resolved friend id, same as a cube import. */
  savePreset(name: string, plan: DraftPlan): Promise<{ ok: true; preset: DraftPreset } | { ok: false; message: string }>;
  /** `DELETE /api/pools/presets/:id` → 204, or a refusal — 403 unless the caller is the preset's own creator (same rule as a cube import, ruling 4/the plan's "Presets" ruling). */
  deletePreset(id: string): Promise<{ ok: true } | { ok: false; message: string }>;
  /** The cubes and sets the caller starred, by pool key (`cubePoolKey`, `setPoolKey`): `GET /api/me/library`'s `poolFavourites`. Throws when the server cannot answer. */
  poolFavourites(): Promise<Set<string>>;
  /** `PUT /api/me/pool-favourites/:poolKey` → the caller's stars as they now are, or a refusal (409 at the cap). */
  setPoolFavourite(poolKey: PoolKey, on: boolean): Promise<{ ok: true; poolFavourites: Set<string> } | { ok: false; message: string }>;
}

/** An import's or a refresh's answer: the cube, and its primer when it has one. */
export type CubeImport = { ok: true; cube: CubeListing; primer?: CubePrimer | null } | { ok: false; message: string };
const ImportedCubeSchema = CubeListingSchema.extend({ primer: CubePrimerSchema.nullable().optional() });

/** `GET /api/me/library`, the caller's own document: its one reader (stars, built decks, starred pools). Throws when it cannot answer. */
export async function meLibrary(what: string, fetchImpl: Fetch = pageFetch, base: string = apiBase()): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await getJson(`${base}me/library`, fetchImpl);
  } catch {
    throw new Error('Could not reach the server.');
  }
  const body = await bodyOf(res);
  if (!res.ok) throw new Error(`Could not load ${what}: ${serverMessage(body, res.status)}.`);
  if (!isRecord(body)) throw new Error(`The server sent something this app cannot read as ${what}.`);
  return body;
}

/** A `poolFavourites` answer's keys (pool key → when starred); an entry without a time is left out. */
export const starredOf = (raw: unknown): Set<string> => new Set(isRecord(raw) ? Object.entries(raw).flatMap(([key, at]) => (typeof at === 'number' ? [key] : [])) : []);

export function poolsClient(fetchImpl: Fetch = pageFetch, base: string = apiBase()): PoolsClient {
  const url = (path: string): string => `${base}pools/cubes${path}`;
  const cardsUrl = (id: string): string => url(`/${encodeURIComponent(id)}/cards`);
  /** Sets and presets sit beside `pools/cubes`, not under it — the pools root, same base. */
  const poolsUrl = (path: string): string => `${base}pools${path}`;

  return {
    async listCubes() {
      let res: Response;
      try {
        res = await getJson(url(''), fetchImpl);
      } catch {
        throw new Error('Could not reach the server.');
      }
      const body = await bodyOf(res);
      if (!res.ok) throw new Error(`Could not load the cube list: ${serverMessage(body, res.status)}.`);
      const parsed = CubeListingSchema.array().safeParse(body);
      if (!parsed.success) throw new Error('The server sent something that is not a cube list.');
      return parsed.data;
    },

    async importCube(source) {
      let res: Response;
      try {
        res = await sendJson(url('/import'), 'POST', source, fetchImpl);
      } catch {
        return { ok: false, message: 'Could not reach the server.' };
      }
      const body = await bodyOf(res);
      if (!res.ok) return { ok: false, message: `Could not import that cube: ${serverMessage(body, res.status)}.` };
      const parsed = ImportedCubeSchema.safeParse(body);
      if (!parsed.success) return { ok: false, message: 'The server imported something that is not a cube.' };
      // A link imported again is the same cube, its cards read anew.
      forgetRead(fetchImpl, cardsUrl(parsed.data.id));
      const { primer = null, ...cube } = parsed.data;
      return { ok: true, cube, primer };
    },

    async refreshCube(id) {
      let res: Response;
      try {
        res = await sendJson(url(`/${encodeURIComponent(id)}/refresh`), 'POST', {}, fetchImpl);
      } catch {
        return { ok: false, message: 'Could not reach the server.' };
      }
      const body = await bodyOf(res);
      if (!res.ok) return { ok: false, message: `Could not refresh that cube: ${serverMessage(body, res.status)}.` };
      const parsed = ImportedCubeSchema.safeParse(body);
      if (!parsed.success) return { ok: false, message: 'The server refreshed something that is not a cube.' };
      forgetRead(fetchImpl, cardsUrl(id));
      const { primer = null, ...cube } = parsed.data;
      return { ok: true, cube, primer };
    },

    async setCubeRuleset(id, ruleset) {
      let res: Response;
      try {
        res = await sendJson(url(`/${encodeURIComponent(id)}/ruleset`), 'PUT', { ruleset }, fetchImpl);
      } catch {
        return { ok: false, message: 'Could not reach the server.' };
      }
      const body = await bodyOf(res);
      if (!res.ok) return { ok: false, message: `Could not save the cube's rules: ${serverMessage(body, res.status)}.` };
      const parsed = CubeListingSchema.safeParse(body);
      return parsed.success ? { ok: true, cube: parsed.data } : { ok: false, message: 'The server saved something that is not a cube.' };
    },

    async deleteCube(id) {
      let res: Response;
      try {
        res = await fetchImpl(url(`/${encodeURIComponent(id)}`), { method: 'DELETE', credentials: 'same-origin' });
      } catch {
        return { ok: false, message: 'Could not reach the server.' };
      }
      if (res.ok) {
        forgetRead(fetchImpl, cardsUrl(id));
        return { ok: true };
      }
      const body = await bodyOf(res);
      return { ok: false, message: `Could not delete that cube: ${serverMessage(body, res.status)}.` };
    },

    async cubeArts(id, n) {
      try {
        const res = await getJson(url(`/${encodeURIComponent(id)}/arts?n=${String(n)}`), fetchImpl);
        if (!res.ok) return null;
        const parsed = CubeArtsSchema.safeParse(await bodyOf(res));
        return parsed.success ? parsed.data.arts : null;
      } catch {
        return null;
      }
    },

    cubeCards(id) {
      return readOnce(fetchImpl, cardsUrl(id), async () => {
        let res: Response;
        try {
          res = await getJson(cardsUrl(id), fetchImpl);
        } catch {
          return null;
        }
        if (!res.ok) return null;
        const body = await bodyOf(res);
        const parsed = DraftCardSchema.array().safeParse(body);
        return parsed.success ? parsed.data : null;
      });
    },

    async listSets() {
      let res: Response;
      try {
        res = await getJson(poolsUrl('/sets'), fetchImpl);
      } catch {
        throw new Error('Could not reach the server.');
      }
      const body = await bodyOf(res);
      if (!res.ok) throw new Error(`Could not load the set list: ${serverMessage(body, res.status)}.`);
      const parsed = SetSummarySchema.array().safeParse(body);
      if (!parsed.success) throw new Error('The server sent something that is not a set list.');
      return parsed.data;
    },

    async listPresets() {
      let res: Response;
      try {
        res = await getJson(poolsUrl('/presets'), fetchImpl);
      } catch {
        throw new Error('Could not reach the server.');
      }
      const body = await bodyOf(res);
      if (!res.ok) throw new Error(`Could not load the presets: ${serverMessage(body, res.status)}.`);
      const parsed = DraftPresetSchema.array().safeParse(body);
      if (!parsed.success) throw new Error('The server sent something that is not a preset list.');
      return parsed.data;
    },

    async savePreset(name, plan) {
      let res: Response;
      try {
        res = await sendJson(poolsUrl('/presets'), 'POST', { name, plan }, fetchImpl);
      } catch {
        return { ok: false, message: 'Could not reach the server.' };
      }
      const body = await bodyOf(res);
      if (!res.ok) return { ok: false, message: `Could not save that preset: ${serverMessage(body, res.status)}.` };
      const parsed = DraftPresetSchema.safeParse(body);
      if (!parsed.success) return { ok: false, message: 'The server saved something that is not a preset.' };
      return { ok: true, preset: parsed.data };
    },

    async deletePreset(id) {
      let res: Response;
      try {
        res = await fetchImpl(poolsUrl(`/presets/${encodeURIComponent(id)}`), { method: 'DELETE', credentials: 'same-origin' });
      } catch {
        return { ok: false, message: 'Could not reach the server.' };
      }
      if (res.ok) return { ok: true };
      const body = await bodyOf(res);
      return { ok: false, message: `Could not delete that preset: ${serverMessage(body, res.status)}.` };
    },

    async poolFavourites() {
      return starredOf((await meLibrary('your favourites', fetchImpl, base)).poolFavourites);
    },

    async setPoolFavourite(poolKey, on) {
      let res: Response;
      try {
        res = await sendJson(`${base}me/pool-favourites/${encodeURIComponent(poolKey)}`, 'PUT', { on }, fetchImpl);
      } catch {
        return { ok: false, message: 'Could not reach the server.' };
      }
      const body = await bodyOf(res);
      if (!res.ok) return { ok: false, message: serverMessage(body, res.status) };
      return { ok: true, poolFavourites: starredOf(isRecord(body) ? body.poolFavourites : null) };
    },
  };
}
