import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { closeMatch, subscribe, type LiveMatch } from './match.ts';

const played: string[] = [];
const navigated: unknown[] = [];
/** The routes navigated to in the place of the page's current entry (`{ replace: true }`). */
const replaced: unknown[] = [];
vi.mock('@hadoku/game-ui/sound/index.ts', () => ({ playRole: (role: string) => played.push(role) }));
vi.mock('@hadoku/game-ui/screens/route.ts', () => ({
  navigate: (route: unknown, options?: { replace?: boolean }) => {
    navigated.push(route);
    if (options?.replace === true) replaced.push(route);
  },
}));
/** Each match's room, answered when the test resolves it. */
const roomAnswers = new Map<string, (room: unknown) => void>();
vi.mock('../../rooms/api.ts', () => ({
  roomsClient: () => ({ roomOfMatch: (matchId: string) => new Promise((resolve) => roomAnswers.set(matchId, resolve)) }),
}));

const { BOARD_WAIT_MS, enterMatch, followMatchOnce, forgetMatchesFollowed, holdOnScreen, knownRoomOfMatch, matchEntry, matchStartSounded, takeWarmMatch, warmMatchesFrom, warmMatchesWith } = await import(
  './matchStart.ts'
);

describe('enterMatch', () => {
  beforeEach(() => {
    played.length = 0;
    navigated.length = 0;
    replaced.length = 0;
  });

  it('sounds the game start once per match, however many paths open it', () => {
    enterMatch('m-1', { sound: true, via: 'start' });
    enterMatch('m-1', { sound: true, via: 'start' });
    expect(played).toEqual(['g.match-start']);
    expect(navigated).toEqual([
      { kind: 'match', matchId: 'm-1' },
      { kind: 'match', matchId: 'm-1' },
    ]);
    expect(matchStartSounded('m-1')).toBe(true);
  });

  it('a rematch is a new match and sounds again', () => {
    enterMatch('m-2', { sound: true, via: 'start' });
    expect(played).toEqual(['g.match-start']);
    expect(matchStartSounded('m-3')).toBe(false);
  });

  it('a game that replaces the board’s own sounds its start, is followed, and takes the board’s place in the history', () => {
    enterMatch('m-4', { sound: true, replace: true, via: 'start' });
    expect(played).toEqual(['g.match-start']);
    expect(navigated).toEqual([{ kind: 'match', matchId: 'm-4' }]);
    expect(replaced).toEqual([{ kind: 'match', matchId: 'm-4' }]);
    followMatchOnce('m-4', true);
    expect(navigated, 'followed: the room never carries this page in again').toHaveLength(1);
  });

  it('a game already under way (Return to game, Watch) walks in the same way, with no start sound', () => {
    enterMatch('m-5', { sound: false, via: 'start' });
    expect(played).toEqual([]);
    expect(matchStartSounded('m-5')).toBe(false);
    expect(navigated).toEqual([{ kind: 'match', matchId: 'm-5' }]);
    expect(replaced).toEqual([]);
  });
});

describe('what walked the page into a match, for the match’s log', () => {
  /** An element inside the control with `testId`, as a press's target: what `closest` finds. */
  const inside = (testId: string): unknown => ({ tagName: 'SPAN', closest: (selector: string) => (selector === '[data-testid]' ? { getAttribute: () => testId } : null) });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('a press records its event, trusted, the control pressed, the route it was pressed on and the caller', () => {
    vi.stubGlobal('event', { type: 'click', isTrusted: true, target: inside('game-result-enter') });
    vi.stubGlobal('location', { hash: '#/room/r-1/table/t-1' });
    enterMatch('m-20', { sound: true, via: 'door-enter' });
    expect(matchEntry('m-20')).toEqual({ entry: 'door-enter', entryEvent: 'click', entryTrusted: true, entryTarget: 'game-result-enter', entryRoute: '#/room/r-1/table/t-1', entryThen: '' });
  });

  it('a walk nobody pressed for (an answer, a follow) records no event and is not trusted', () => {
    vi.stubGlobal('location', { hash: '#/room/r-1' });
    followMatchOnce('m-21', true);
    expect(matchEntry('m-21')).toEqual({ entry: 'follow', entryEvent: 'none', entryTrusted: false, entryTarget: '-', entryRoute: '#/room/r-1', entryThen: '' });
  });

  it('a script’s own click is recorded as untrusted', () => {
    vi.stubGlobal('event', { type: 'click', isTrusted: false, target: inside('pod-tables-play') });
    enterMatch('m-22', { sound: true, via: 'door-enter' });
    expect(matchEntry('m-22')).toMatchObject({ entry: 'door-enter', entryEvent: 'click', entryTrusted: false, entryTarget: 'pod-tables-play' });
  });

  it('the first way in is the record; every later one is listed after it', () => {
    enterMatch('m-23', { sound: true, via: 'start' });
    vi.stubGlobal('event', { type: 'click', isTrusted: true, target: inside('pod-tables-play') });
    followMatchOnce('m-23', true);
    enterMatch('m-23', { sound: true, via: 'door-enter' });
    expect(matchEntry('m-23')).toMatchObject({ entry: 'start', entryEvent: 'none', entryTrusted: false, entryThen: 'door-enter:click:T' });
    expect(matchEntry('m-24'), 'a match this page never entered has no record').toBeUndefined();
  });
});

describe('the walk from the room to the board (w79d, item 5)', () => {
  /** Just enough of a handle for `subscribe` and `closeMatch`: what the opener's socket would fold. */
  function fakeMatch(matchId: string): LiveMatch & { closed: boolean } {
    const match = {
      matchId,
      view: null,
      lastError: null,
      asks: [],
      askClock: new Map(),
      connected: false,
      revision: 0,
      listeners: new Set<() => void>(),
      closed: false,
      transport: { disconnect: () => (match.closed = true) },
    };
    return match as unknown as LiveMatch & { closed: boolean };
  }
  const changed = (match: LiveMatch, change: Partial<LiveMatch>): void => {
    Object.assign(match, change);
    for (const listener of match.listeners) listener();
  };
  let opened: (LiveMatch & { closed: boolean })[];
  const opener = {
    open: (matchId: string) => {
      const match = fakeMatch(matchId);
      opened.push(match);
      return match;
    },
    subscribe,
    close: closeMatch,
  };

  beforeEach(() => {
    vi.useFakeTimers();
    navigated.length = 0;
    roomAnswers.clear();
    opened = [];
    forgetMatchesFollowed();
    warmMatchesWith(opener);
  });
  afterEach(() => {
    warmMatchesWith(null);
    warmMatchesFrom(null);
    vi.useRealTimers();
  });

  it('keeps the room up until the board has a state and its room is known, then hands the same handle to the match screen', async () => {
    enterMatch('m-10', { sound: true, via: 'start' });
    enterMatch('m-10', { sound: true, via: 'start' });
    expect(opened).toHaveLength(1);
    expect(navigated).toEqual([]);
    changed(opened[0]!, { connected: true });
    changed(opened[0]!, { view: {} as LiveMatch['view'] });
    expect(navigated, 'the room of the match is not known yet').toEqual([]);
    const room = { id: 'r-1' };
    roomAnswers.get('m-10')!(room);
    await vi.waitFor(() => expect(navigated).toEqual([{ kind: 'match', matchId: 'm-10' }]));
    expect(knownRoomOfMatch('m-10')).toBe(room);
    expect(takeWarmMatch('m-10')).toBe(opened[0]);
    expect(takeWarmMatch('m-10')).toBeNull();
    vi.advanceTimersByTime(BOARD_WAIT_MS);
    expect(opened[0]!.closed).toBe(false);
  });

  it('a refusal hands over as soon as the room is answered, so the board can say it', async () => {
    enterMatch('m-11', { sound: true, via: 'start' });
    roomAnswers.get('m-11')!(null);
    await Promise.resolve();
    expect(navigated).toEqual([]);
    changed(opened[0]!, { lastError: 'forge:join was refused: unknown-match' });
    expect(navigated).toEqual([{ kind: 'match', matchId: 'm-11' }]);
    expect(knownRoomOfMatch('m-11')).toBeNull();
  });

  it('a board that never draws hands over after the wait, and a handle nobody adopts is closed', () => {
    enterMatch('m-12', { sound: true, via: 'start' });
    vi.advanceTimersByTime(BOARD_WAIT_MS - 1);
    expect(navigated).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(navigated).toEqual([{ kind: 'match', matchId: 'm-12' }]);
    vi.advanceTimersByTime(BOARD_WAIT_MS);
    expect(opened[0]!.closed).toBe(true);
    expect(takeWarmMatch('m-12')).toBeNull();
  });

  it('a match the screen already holds is not opened again: the second socket would replace the screen\'s', () => {
    const release = holdOnScreen('m-13');
    enterMatch('m-13', { sound: true, via: 'start' });
    expect(opened).toHaveLength(0);
    expect(navigated).toEqual([{ kind: 'match', matchId: 'm-13' }]);
    release();
    enterMatch('m-13', { sound: true, via: 'start' });
    expect(opened).toHaveLength(1);
  });

  it('a match entered before the board has loaded waits for it, and still walks in warm', async () => {
    warmMatchesWith(null);
    let landed: (loaded: typeof opener) => void = () => undefined;
    warmMatchesFrom(() => new Promise((resolve) => (landed = resolve)));
    enterMatch('m-14', { sound: true, via: 'start' });
    expect(navigated, 'not in cold while the board is on its way').toEqual([]);
    landed(opener);
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    roomAnswers.get('m-14')!({ id: 'r-14' });
    changed(opened[0]!, { view: {} as LiveMatch['view'] });
    await vi.waitFor(() => expect(navigated).toEqual([{ kind: 'match', matchId: 'm-14' }]));
    expect(takeWarmMatch('m-14')).toBe(opened[0]);
  });

  it('a board that cannot load is entered cold', async () => {
    warmMatchesWith(null);
    warmMatchesFrom(() => Promise.reject(new Error('chunk gone')));
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    enterMatch('m-15', { sound: true, via: 'start' });
    await vi.waitFor(() => expect(navigated).toEqual([{ kind: 'match', matchId: 'm-15' }]));
    expect(opened).toHaveLength(0);
    expect(warned).toHaveBeenCalledOnce();
    warned.mockRestore();
  });
});
