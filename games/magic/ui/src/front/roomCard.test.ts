/*
 * The room card's derived symbols and state — every `gameType`, Constructed mode and phase the
 * brief lists (`docs/planning/wave77-2026-10-27.md` §A's "Done when": covered here without mounting
 * a component, since the derivation is pure (`./roomCard.ts`)).
 */
import { describe, expect, it } from 'vitest';
import type { PodView, RoomTable } from '@hadoku/shared';
import type { MagicRoomGame } from '@hadoku/shared';
import { AI_SEAT, CLOSED_SEAT, OPEN_ROOM_LOCKS } from '@hadoku/shared';

import { parseRoomView, type RoomView } from '../rooms/api.ts';
import { roomCardView, roomFamily } from './roomCard.ts';

const table = (over: Partial<RoomTable> = {}): RoomTable => ({
  id: 't-1',
  players: [],
  matchId: null,
  series: { length: 1, wins: [0, 0], games: [], phase: 'seating' },
  ...over,
});

const pod = (over: Partial<PodView> & { phase: PodView['phase'] }): PodView => ({
  seats: new Array(8).fill(null) as PodView['seats'],
  round: 0,
  rounds: 0,
  results: [],
  standings: [],
  pairings: [],
  bye: null,
  drafters: [],
  built: [],
  personas: {},
  plan: null,
  roundNames: null,
  verdict: null,
  ...over,
});

/** A member, and the 1v1 table or the pod lobby seats those members sit at. */
const person = (id: string, name = id) => ({ id, name, joinedAt: '', ready: false });
const atTable = (...ids: string[]) => table({ players: ids.map((id) => ({ memberId: id, name: id })) });
const podSeats = (...ids: string[]): PodView['seats'] => Array.from({ length: Math.max(8, Math.ceil(ids.length / 8) * 8) }, (_, i) => (ids[i] === undefined ? null : { memberId: ids[i]!, name: ids[i]! }));

const room = ({ format = '2026-01-01', mode = 'classic', modeOptions = {}, clientMode = 'builtin', draftStartedAt = null, pod = null, ai, ...over }: Partial<RoomView> & Partial<MagicRoomGame> = {}): RoomView => {
  const game = { format, mode, modeOptions, clientMode, draftStartedAt, pod, ...(ai === undefined ? {} : { ai }) };
  return {
    id: 'r-1',
    name: 'Table',
    creator: '',
    leader: '',
    gameType: 'constructed-1v1',
    settings: { handSmoothing: true, tournament: false, tournamentDecks: 'locked', clock: 'auto' as const, clockStart: 'seated' as const, pickTimer: { on: false, speed: 1 }, draftBots: 'model' as const, botsPlay: true, deckEdits: true },
    locks: { ...OPEN_ROOM_LOCKS },
    locked: false,
    members: [{ id: 'm1', name: 'alice', joinedAt: '', ready: false }],
    seats: [],
    tables: [table()],
    matchId: null,
    createdAt: '',
    testing: false,
    scheduledFor: null,
    you: { id: 'm1', leader: true, ready: false },
    game,
    ...over,
  };
};

describe('roomCardView — Constructed modes', () => {
  it('reads Classic as a chip with the room’s own era label (ruling 5), and Free play by its name', () => {
    expect(roomCardView(room({ mode: 'classic', modeOptions: {}, format: '2018-07-13' }), false).mode).toMatchObject({ icon: 'classic', text: 'Standard 2018' });
    expect(roomCardView(room({ mode: 'classic', modeOptions: {}, format: 'modern-2011-07-15' }), false).mode).toMatchObject({ icon: 'classic', text: 'Modern 2011' });
    expect(roomCardView(room({ mode: 'classic', modeOptions: {}, format: 'legacy-2011-07-15' }), false).mode).toMatchObject({ icon: 'classic', text: 'Legacy 2011' });
    expect(roomCardView(room({ mode: 'classic', modeOptions: {}, format: 'vintage-2002-07-01' }), false).mode).toMatchObject({ icon: 'classic', text: 'Vintage 2002' });
    expect(roomCardView(room({ mode: 'freeplay', modeOptions: {}, format: 'free' }), false).mode).toMatchObject({ icon: null, text: 'Free play' });
  });

  it('reads Gauntlet as its family and year, either alone, or Any era when neither is chosen', () => {
    expect(roomCardView(room({ mode: 'gauntlet', modeOptions: { family: 'modern' } }), false).mode).toMatchObject({ icon: 'gauntlet', text: 'Modern' });
    expect(roomCardView(room({ mode: 'gauntlet', modeOptions: { family: 'legacy', year: 2020 } }), false).mode).toMatchObject({ icon: 'gauntlet', text: 'Legacy 2020' });
    expect(roomCardView(room({ mode: 'gauntlet', modeOptions: { year: 2015 } }), false).mode).toMatchObject({ icon: 'gauntlet', text: '2015' });
    expect(roomCardView(room({ mode: 'gauntlet', modeOptions: {} }), false).mode).toMatchObject({ icon: 'gauntlet', text: 'Any era' });
  });

  it('reads All Random as its pool, Full for the whole library', () => {
    expect(roomCardView(room({ mode: 'random', modeOptions: { pool: 'full' } }), false).mode).toMatchObject({ icon: 'random', text: 'Full' });
    expect(roomCardView(room({ mode: 'random', modeOptions: { pool: 'legacy' } }), false).mode).toMatchObject({ icon: 'random', text: 'Legacy' });
  });

  it('draws no mode icon for a draft, and its cube or plan name instead', () => {
    const drafted = room({ gameType: 'draft', mode: null, modeOptions: null, pod: pod({ phase: 'lobby', plan: { rounds: [{ kind: 'cube', cubeId: 'c1' }, { kind: 'cube', cubeId: 'c1' }, { kind: 'cube', cubeId: 'c1' }] }, roundNames: ['Vintage Cube', 'Vintage Cube', 'Vintage Cube'] }) });
    expect(roomCardView(drafted, false).mode).toMatchObject({ icon: null, text: 'Vintage Cube' });
    const noPlan = room({ gameType: 'draft', mode: null, modeOptions: null, pod: pod({ phase: 'lobby' }) });
    expect(roomCardView(noPlan, false).mode.icon).toBeNull();
  });
});

describe('roomCardView — a room made for an event', () => {
  const now = Date.parse('2026-10-28T12:00:00Z');
  it('reads Scheduled and how long until it starts while it waits in its lobby, and acts as a lobby', () => {
    const view = roomCardView(room({ scheduledFor: '2026-10-30T15:00:00.000Z' }), false, now);
    expect(view.state).toEqual({ key: 'lobby', label: 'Scheduled', detail: 'in 2d 3h' });
    expect(view.primaryAction).toBe(roomCardView(room(), false, now).primaryAction);
  });
  it('is a plain lobby once its start has passed', () => {
    expect(roomCardView(room({ scheduledFor: '2026-10-28T11:00:00.000Z' }), false, now).state.label).toBe('Lobby');
  });
});

describe('roomCardView — tournament and seats', () => {
  it('is a tournament for every draft, and for a constructed room with settings.tournament on', () => {
    expect(roomCardView(room({ gameType: 'draft', pod: pod({ phase: 'lobby' }) }), false).tournament).toBe(true);
    expect(roomCardView(room({ settings: { handSmoothing: true, tournament: true, tournamentDecks: 'locked', clock: 'auto' as const, clockStart: 'seated' as const, pickTimer: { on: false, speed: 1 }, draftBots: 'model' as const, botsPlay: true, deckEdits: true }, pod: pod({ phase: 'lobby' }) }), false).tournament).toBe(true);
    expect(roomCardView(room(), false).tournament).toBe(false);
  });

  it('counts seats out of 8 for any pod, and out of 2 for a plain constructed room', () => {
    expect(roomCardView(room({ gameType: 'draft', pod: pod({ phase: 'lobby' }), members: [{ id: 'm1', name: 'a', joinedAt: '', ready: false }] }), false).seatsCapacity).toBe(8);
    expect(roomCardView(room({ tables: [atTable('m1')] }), false)).toMatchObject({ seatsCapacity: 2, seatsFilled: 1 });
  });

  it('a pod room with 8 members still offers Join: past 8 the room drafts as several pods, and counts the pod now filling, up to 64', () => {
    const members = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `m${String(i)}`, name: `p${String(i)}`, joinedAt: '', ready: false }));
    const lobby = (n: number) => roomCardView(room({ gameType: 'draft', pod: pod({ phase: 'lobby', seats: podSeats(...members(n).map((m) => m.id)) }), members: members(n) }), false);
    expect(lobby(8)).toMatchObject({ primaryAction: 'Join', seatsFilled: 8, seatsCapacity: 16 });
    expect(lobby(13)).toMatchObject({ primaryAction: 'Join', seatsCapacity: 16 });
    expect(lobby(63)).toMatchObject({ primaryAction: 'Join', seatsCapacity: 64 });
    expect(lobby(64)).toMatchObject({ primaryAction: 'Watch', seatsFilled: 64, seatsCapacity: 64 });
  });
});

describe('roomCardView — state, every phase', () => {
  it('a plain constructed room: lobby, playing, sideboarding/between, done', () => {
    // Ruling 9 (2026-10-27): "Waiting for players", not "Waiting for a player".
    expect(roomCardView(room({ tables: [table({ series: { length: 1, wins: [0, 0], games: [], phase: 'seating' } })] }), false).state).toMatchObject({ key: 'lobby', label: 'Lobby', detail: 'Waiting for players' });

    const playing = room({
      tables: [table({ id: 't-1', series: { length: 3, wins: [1, 0], games: [{ matchId: 'm-1', winner: 0 }], phase: 'playing' } })],
      matchId: 'm-2',
      tableGames: { 't-1': { decks: [null, null], live: { turn: 7, active: 0, life: [18, 20], hand: [3, 4] }, entered: [true, true] } },
      members: [{ id: 'm1', name: 'a', joinedAt: '', ready: false }, { id: 'm2', name: 'b', joinedAt: '', ready: false }],
    });
    expect(roomCardView(playing, false).state).toMatchObject({ key: 'playing', label: 'Playing', detail: 'Game 2 · turn 7' });

    const sideboarding = room({ tables: [table({ series: { length: 3, wins: [1, 0], games: [{ matchId: 'm-1', winner: 0 }], phase: 'sideboarding' } })] });
    expect(roomCardView(sideboarding, false).state).toMatchObject({ key: 'sideboarding', label: 'Sideboarding', detail: 'Game 2 next' });

    const done = room({ tables: [table({ series: { length: 1, wins: [1, 0], games: [{ matchId: 'm-1', winner: 0 }], phase: 'done' } })] });
    expect(roomCardView(done, false).state).toMatchObject({ key: 'done', label: 'Done', detail: null });
  });

  it('a pod: lobby, drafting, building, rounds (with its round detail), done', () => {
    expect(roomCardView(room({ gameType: 'draft', members: [{ id: 'm1', name: 'a', joinedAt: '', ready: false }, { id: 'm2', name: 'b', joinedAt: '', ready: false }], pod: pod({ phase: 'lobby', seats: podSeats('m1', 'm2') }) }), false).state).toMatchObject({ key: 'lobby', label: 'Lobby', detail: null });
    expect(roomCardView(room({ gameType: 'draft', pod: pod({ phase: 'drafting' }) }), false).state).toMatchObject({ key: 'drafting', label: 'Drafting', detail: null });
    expect(roomCardView(room({ gameType: 'draft', pod: pod({ phase: 'building' }) }), false).state).toMatchObject({ key: 'building', label: 'Building', detail: null });
    expect(roomCardView(room({ gameType: 'draft', pod: pod({ phase: 'rounds', round: 2, rounds: 3 }) }), false).state).toMatchObject({ key: 'rounds', label: 'Rounds', detail: 'Round 2 of 3' });
    expect(roomCardView(room({ gameType: 'draft', pod: pod({ phase: 'done' }) }), false).state).toMatchObject({ key: 'done', label: 'Done', detail: null });
  });
});

describe('roomCardView — the way in', () => {
  it('offers Join to a non-member with an open seat in the lobby', () => {
    expect(roomCardView(room(), false).primaryAction).toBe('Join');
  });

  it('offers Join to a member, whatever the state', () => {
    expect(roomCardView(room(), true).primaryAction).toBe('Join');
    const playing = room({ tables: [table({ series: { length: 1, wins: [0, 0], games: [], phase: 'playing' } })] });
    expect(roomCardView(playing, true).primaryAction).toBe('Join');
  });

  it('offers Watch to a non-member once the room is full or no longer in its lobby', () => {
    const full = room({ members: [{ id: 'm1', name: 'a', joinedAt: '', ready: false }, { id: 'm2', name: 'b', joinedAt: '', ready: false }], tables: [atTable('m1', 'm2')] });
    expect(roomCardView(full, false).primaryAction).toBe('Watch');
    const playing = room({ tables: [table({ series: { length: 1, wins: [0, 0], games: [], phase: 'playing' } })] });
    expect(roomCardView(playing, false).primaryAction).toBe('Watch');
  });

  it('adds a second Watch only when a Forge match is actually running, and never doubles up when Watch is already primary', () => {
    const live = room({ matchId: 'm-1', members: [{ id: 'm1', name: 'a', joinedAt: '', ready: false }, { id: 'm2', name: 'b', joinedAt: '', ready: false }], tables: [atTable('m1', 'm2')] });
    expect(roomCardView(live, true).extraWatch).toBe(true);
    expect(roomCardView(live, false).extraWatch).toBe(false); // primary is already Watch
    expect(roomCardView(room(), false).extraWatch).toBe(false); // nothing live
  });

  it('a full room’s primary action is Watch (ruling 7)', () => {
    const full = room({ members: [{ id: 'm1', name: 'a', joinedAt: '', ready: false }, { id: 'm2', name: 'b', joinedAt: '', ready: false }], tables: [atTable('m1', 'm2')] });
    expect(roomCardView(full, false).primaryAction).toBe('Watch');
    const fullPod = room({
      gameType: 'draft',
      // Full at 64: past 8 a room drafts as several pods (w84b).
      members: new Array(64).fill(null).map((_, i) => ({ id: `m${String(i)}`, name: `p${String(i)}`, joinedAt: '', ready: false })),
      pod: pod({ phase: 'lobby', seats: podSeats(...Array.from({ length: 64 }, (_, i) => `m${String(i)}`)) }),
    });
    expect(roomCardView(fullPod, false).primaryAction).toBe('Watch');
  });

  it('every in-progress room — any state but Lobby and Done — gets Watch beside its primary action, even with no Forge match actually running yet (ruling 7)', () => {
    // A member (primary is Join) in a drafting pod: no Forge match running (it's still a draft), but the room
    // is "in progress", so Watch belongs beside Join.
    const drafting = room({ gameType: 'draft', mode: null, modeOptions: null, pod: pod({ phase: 'drafting' }) });
    expect(roomCardView(drafting, true)).toMatchObject({ primaryAction: 'Join', extraWatch: true });

    const building = room({ gameType: 'draft', mode: null, modeOptions: null, pod: pod({ phase: 'building' }) });
    expect(roomCardView(building, true)).toMatchObject({ primaryAction: 'Join', extraWatch: true });

    const rounds = room({ gameType: 'draft', mode: null, modeOptions: null, pod: pod({ phase: 'rounds', round: 1, rounds: 3 }) });
    expect(roomCardView(rounds, true)).toMatchObject({ primaryAction: 'Join', extraWatch: true });

    const sideboarding = room({ tables: [table({ series: { length: 3, wins: [1, 0], games: [{ matchId: 'm-1', winner: 0 }], phase: 'sideboarding' } })] });
    expect(roomCardView(sideboarding, true)).toMatchObject({ primaryAction: 'Join', extraWatch: true });

    // Lobby and Done never get the extra Watch.
    expect(roomCardView(room(), true).extraWatch).toBe(false);
    const done = room({ tables: [table({ series: { length: 1, wins: [1, 0], games: [{ matchId: 'm-1', winner: 0 }], phase: 'done' } })] });
    expect(roomCardView(done, true).extraWatch).toBe(false);
  });

  it('reads Bo1/Bo3 off the room’s first table', () => {
    const bo3 = room({ tables: [table({ series: { length: 3, wins: [0, 0], games: [], phase: 'seating' } })] });
    expect(roomCardView(bo3, false).series).toBe('Bo3');
    expect(roomCardView(room(), false).series).toBe('Bo1');
  });
});

/** Which background a card draws: its format family, from the same ids the mode chip reads. */
describe('roomFamily', () => {
  it('reads a Classic format id, a Gauntlet era, an All Random pool, and draft', () => {
    expect(roomFamily(room({ format: '2018-07-13' }))).toBe('standard');
    expect(roomFamily(room({ format: 'modern-2011-07-15' }))).toBe('modern');
    expect(roomFamily(room({ format: 'legacy-2011-07-15' }))).toBe('legacy');
    expect(roomFamily(room({ format: 'vintage-2002-07-01' }))).toBe('vintage');
    expect(roomFamily(room({ format: 'free' }))).toBe('other');
    expect(roomFamily(room({ mode: 'gauntlet', modeOptions: { family: 'legacy', year: 2004 } }))).toBe('legacy');
    expect(roomFamily(room({ mode: 'random', modeOptions: { pool: 'vintage' } }))).toBe('vintage');
    expect(roomFamily(room({ mode: 'gauntlet', modeOptions: { family: 'modern' } }))).toBe('modern');
    expect(roomFamily(room({ mode: 'gauntlet', modeOptions: {} }))).toBe('standard');
    expect(roomFamily(room({ mode: 'random', modeOptions: { pool: 'full' } }))).toBe('other');
    expect(roomFamily(room({ mode: 'random', modeOptions: { pool: 'modern' } }))).toBe('modern');
    expect(roomFamily(room({ gameType: 'draft' }))).toBe('draft');
  });
});

describe('roomCardView — the seats it draws', () => {
  const alice = { id: 'm1', name: 'alice', joinedAt: '', ready: false, avatarId: 'sage' };
  const bob = { id: 'm2', name: 'bob', joinedAt: '', ready: false };
  const names = (v: ReturnType<typeof roomCardView>) => v.seats.map((s) => (s.kind === 'open' ? null : s.name));

  it('a 1v1 room: the host first, then the other seat, open when nobody holds it; an open seat is a way in while it is a lobby', () => {
    const seated = (...players: { id: string; name: string }[]) => table({ players: players.map((p) => ({ memberId: p.id, name: p.name })) });
    const one = roomCardView(room({ leader: 'm1', members: [alice], tables: [seated(alice)] }), false);
    expect(names(one)).toEqual(['alice', null]);
    expect(one.seats[0]).toMatchObject({ avatarId: 'sage' });
    expect(one.seatJoinable).toBe(true);
    expect(names(roomCardView(room({ leader: 'm2', members: [alice, bob], tables: [seated(alice, bob)] }), false))).toEqual(['bob', 'alice']);
    expect(names(roomCardView(room({ members: [], tables: [table()] }), false))).toEqual([null, null]);
  });

  it('a seat no one may take is drawn, never offered: a full room, or one already playing', () => {
    const full = roomCardView(room({ members: [alice, bob], tables: [table({ players: [{ memberId: 'm1', name: 'alice' }, { memberId: 'm2', name: 'bob' }] })] }), false);
    expect(full.seatJoinable).toBe(false);
    const playing = table({ players: [{ memberId: 'm1', name: 'alice' }], series: { length: 1, wins: [0, 0], games: [], phase: 'playing' } });
    expect(roomCardView(room({ members: [alice], tables: [playing] }), false)).toMatchObject({ seatJoinable: false, seats: [{ kind: 'taken' }, { kind: 'open' }] });
  });

  it('the AI holding a seat is drawn as the room’s AI', () => {
    const v = roomCardView(room({ leader: 'm1', ai: { name: 'Cleric', avatarId: 'cleric' }, tables: [table({ players: [{ memberId: 'm1', name: 'alice' }, { memberId: 'ai', name: 'AI' }] })] }), false);
    expect(v.seats[1]).toMatchObject({ kind: 'taken', name: 'Cleric', avatarId: 'cleric' });
  });

  describe('the room’s AI, read from the wire', () => {
    // A body as `/api/rooms` answers it, a 1v1 table with alice against the AI: the room's AI inside
    // `game`. Parsed exactly as the room screen parses it (`parseRoomView`).
    const body = (ai: { top?: boolean; game?: boolean }) => ({
      id: 'r-0123456789ab',
      name: 'Table',
      creator: 'm1',
      leader: 'm1',
      gameType: 'constructed-1v1',
      game: { format: '2026-01-01', mode: 'classic', modeOptions: {}, clientMode: 'builtin', draftStartedAt: null, pod: null, ...(ai.game === true ? { ai: { name: 'Cleric', avatarId: 'cleric' } } : {}) },
      settings: { handSmoothing: true, tournament: false, tournamentDecks: 'locked', clock: 'auto', clockStart: 'seated', pickTimer: { on: false, speed: 1 }, draftBots: 'model', botsPlay: true, deckEdits: true },
      locks: { ...OPEN_ROOM_LOCKS },
      locked: false,
      members: [{ id: 'm1', name: 'alice', joinedAt: '', ready: false }],
      seats: ['m1', null],
      tables: [{ id: 't-00000001', players: [{ memberId: 'm1', name: 'alice' }, { memberId: 'ai', name: 'AI' }], matchId: null, series: { length: 1, wins: [0, 0], games: [], phase: 'seating' } }],
      matchId: null,
      createdAt: '',
      testing: false,
      scheduledFor: null,
      you: { id: 'm1', leader: true, ready: false },
      ...(ai.top === true ? { ai: { name: 'Cleric', avatarId: 'cleric' } } : {}),
    });

    it.each([
      ['game.ai', { game: true }],
      ['game.ai, a stray top-level copy beside it unread', { top: true, game: true }],
    ])('%s', (_, ai) => {
      const view = parseRoomView(body(ai));
      expect(view).not.toBeNull();
      expect(roomCardView(view!, false).seats[1]).toMatchObject({ kind: 'taken', name: 'Cleric', avatarId: 'cleric' });
    });
  });

  it('a pod in its lobby draws its own seat order; past 8, the pod now filling and a count of the rest', () => {
    const seats = [{ memberId: 'm1', name: 'alice' }, null, { memberId: 'm2', name: 'bob' }, null, null, null, null, null];
    const small = roomCardView(room({ gameType: 'draft', members: [alice, bob], pod: pod({ phase: 'lobby', seats }) }), false);
    expect(names(small)).toEqual(['alice', null, 'bob', null, null, null, null, null]);
    expect(small.seatsMore).toBe(0);
    const members = Array.from({ length: 9 }, (_, i) => ({ id: `p${String(i)}`, name: `p${String(i)}`, joinedAt: '', ready: false }));
    const big = roomCardView(room({ gameType: 'draft', members, pod: pod({ phase: 'lobby', seats: members.map((m) => ({ memberId: m.id, name: m.name })) }) }), false);
    expect(big.seatsCapacity).toBe(16);
    expect(names(big)).toEqual(['p8', null, null, null, null, null, null, null]);
    expect(big.seatsMore).toBe(8);
  });

  it('a pod past its lobby (its seats cleared) draws its drafters: a member who did not sit is not one, a drafter who left reads as the account they left as', () => {
    const v = roomCardView(room({ gameType: 'draft', members: [alice, bob, person('m3', 'carol')], pod: pod({ phase: 'drafting', drafters: ['m1', 'm2', 'm9'], personas: { m9: { name: 'dave', avatarId: 'rogue' } } }) }), false);
    expect(names(v)).toEqual(['alice', 'bob', 'dave']);
    expect(v.seats[2]).toMatchObject({ avatarId: 'rogue' });
    expect(v.seatJoinable).toBe(false);
  });
});

describe('roomCardView — who a room counts: its players, never its watchers (#17)', () => {
  // The Major (2026-11-29): a pod of 8 drafters in a room of 19 members read "19" on its card.
  const crowd = Array.from({ length: 19 }, (_, i) => person(`m${String(i)}`));
  const eight = crowd.slice(0, 8).map((m) => m.id);

  it('a pod in its lobby counts its taken seats, an AI’s too, and never a closed one or a member standing by', () => {
    const v = roomCardView(room({ gameType: 'draft', members: crowd, pod: pod({ phase: 'lobby', seats: podSeats(...eight.slice(0, 6), AI_SEAT, CLOSED_SEAT) }) }), false);
    expect(v).toMatchObject({ seatsFilled: 7, seatsCapacity: 8, seatsMore: 0, primaryAction: 'Join' });
  });

  it('a pod past its lobby counts its drafters, in every phase', () => {
    for (const phase of ['drafting', 'building', 'rounds', 'done'] as const) {
      const v = roomCardView(room({ gameType: 'draft', members: crowd, pod: pod({ phase, drafters: eight }) }), false);
      expect(v.seatsFilled, phase).toBe(8);
      expect(v.seats, phase).toHaveLength(8);
      expect(v.seatsMore, phase).toBe(0);
    }
  });

  it('a 1v1 room counts its table’s players, the AI among them, never a watcher', () => {
    expect(roomCardView(room({ members: crowd.slice(0, 3), tables: [atTable('m0')] }), false)).toMatchObject({ seatsFilled: 1, seatsCapacity: 2, primaryAction: 'Join' });
    expect(roomCardView(room({ members: crowd.slice(0, 1), tables: [atTable('m0', 'ai')] }), false)).toMatchObject({ seatsFilled: 2, primaryAction: 'Watch' });
  });

  it('waits for players until two sit, however many members stand by', () => {
    expect(roomCardView(room({ members: crowd.slice(0, 3), tables: [atTable('m0')] }), false).state.detail).toBe('Waiting for players');
    expect(roomCardView(room({ gameType: 'draft', members: crowd, pod: pod({ phase: 'lobby', seats: podSeats('m0') }) }), false).state.detail).toBe('Waiting for players');
    expect(roomCardView(room({ gameType: 'draft', members: crowd.slice(0, 2), pod: pod({ phase: 'lobby', seats: podSeats('m0', AI_SEAT) }) }), false).state.detail).toBeNull();
  });
});

/**
 * A registered non-Magic room (bomberman, say): `@hadoku/shared`'s `isMagicGameType` answers
 * false for ANY id outside Magic's own two, with no dependence on the open registry
 * (`game-type-spec.ts`) — this file never needs bomberman actually registered to prove it reads
 * such a room as the plain platform card, name/seats/faces, no Magic scene.
 */
describe('roomCardView — a registered non-Magic room (the platform card)', () => {
  const alice = { id: 'm1', name: 'alice', joinedAt: '', ready: false, avatarId: 'sage' };
  const bob = { id: 'm2', name: 'bob', joinedAt: '', ready: false };
  const bomberman = (over: Partial<RoomView> = {}) => room({ gameType: 'bomberman', mode: null, modeOptions: null, ...over });

  it('names the game in the mode chip rather than the Magic-only "Mode unset", and shows no series chip', () => {
    const view = roomCardView(bomberman(), false);
    expect(view.mode).toEqual({ icon: null, text: 'Bomberman' });
    expect(view.series).toBeNull();
    expect(view.tournament).toBe(false);
    expect(roomFamily(bomberman())).toBe('other');
  });

  it('draws every member as a filled seat — faces, not a Magic table or pod', () => {
    const view = roomCardView(bomberman({ members: [alice, bob] }), false);
    expect(view.seats).toEqual([
      { kind: 'taken', id: 'm1', name: 'alice', avatarId: 'sage', look: undefined },
      { kind: 'taken', id: 'm2', name: 'bob', avatarId: undefined, look: undefined },
    ]);
    expect(view.seatsMore).toBe(0);
    expect(view).toMatchObject({ seatsFilled: 2, seatsCapacity: 2 });
  });

  it('still offers Join past two members — unlike a plain constructed room, which would already say Watch', () => {
    const members = [alice, bob, { id: 'm3', name: 'carol', joinedAt: '', ready: false }];
    expect(roomCardView(bomberman({ members }), false).primaryAction).toBe('Join');
    // The same member count on a plain constructed room is already full.
    expect(roomCardView(room({ members: members.slice(0, 2), tables: [atTable('m1', 'm2')] }), false).primaryAction).toBe('Watch');
  });
});
