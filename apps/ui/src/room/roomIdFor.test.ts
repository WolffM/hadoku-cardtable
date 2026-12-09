// @vitest-environment jsdom
/* `App.tsx`'s `roomIdFor`, which no chrome renders: jsdom only because `App.tsx` is a page module. */
import { describe, expect, it } from 'vitest';

import { roomKeyFor } from '@hadoku/game-ui/room/RoomShell.tsx';
import { parseRoute } from '@hadoku/game-ui/screens/route.ts';
import { roomIdFor } from '../App.tsx';

/*
 * The room this screen puts the chat in, for a `#/match/<id>`
 * route. `App.tsx`'s own `roomIdFor` is the function `RoomShell`'s `roomId`
 * prop is built from; testing it here rather than rendering
 * the whole app keeps this a pure-function test.
 *
 * `matchRoom` is `App.tsx`'s own name for the match's resolved room
 * (`useMatchRoomId`, built on `roomsClient().roomOfMatch`) — the second
 * argument stands in for it, exactly as `App` would pass it once that fetch
 * answers.
 *
 * `useMatchRoomId` answers `null` for two different reasons (not
 * yet answered, and answered "no room"), and `roomIdFor` used to pass that
 * bare `null` straight to `RoomShell` either way. That let a match's chrome
 * flip on AFTER the board's first layout once the real room resolved — the
 * board drawn once at full width, then again narrowed — and left a
 * genuinely roomless match (a scenario, a direct vs-AI game) with no chat at
 * all. Falling back to the route's own `matchId` fixes both: the chrome's presence is decided on the first
 * render, and a roomless match still gets a chat, its own.
 */
describe('the room a match route puts the chat in', () => {
  it('is the match’s OWN room, not a room keyed by the match id', () => {
    const route = parseRoute('#/match/m-090bf01ba811');
    expect(route).toEqual({ kind: 'match', matchId: 'm-090bf01ba811' });

    // The match's room, as `roomOfMatch` answered it — a DIFFERENT id from
    // the match's own. Answering `route.matchId` for the `match` case makes
    // this assertion fail: the function would answer the match id instead of
    // the room id below.
    expect(roomIdFor(route, 'r-cube-night')).toBe('r-cube-night');
  });

  it('falls back to the match’s OWN key while unresolved, and permanently for a match with no room — never a bare null (wave 72 §R)', () => {
    const route = parseRoute('#/match/m-090bf01ba811');
    // `null` stands for BOTH "not answered yet" and "answered: no room" —
    // `useMatchRoomId` never tells them apart — and both fall back the same
    // way: to the match's own id, which `roomKeyFor` turns into the match's
    // own `cardtable-m-<id>` chat.
    // Reverting this fallback (`return matchRoomId;`) makes this fail: the
    // function would answer `null` instead.
    expect(roomIdFor(route, null)).toBe('m-090bf01ba811');
    expect(roomKeyFor(roomIdFor(route, null)!)).toBe('cardtable-m-090bf01ba811');
  });

  it('every other route is unchanged by the new parameter', () => {
    const ignored = 'r-should-be-ignored';
    expect(roomIdFor(parseRoute('#/room/r-cube-night'), null)).toBe('r-cube-night');
    expect(roomIdFor(parseRoute('#/draft/pod-1'), ignored)).toBe('pod-1');
    expect(roomIdFor(parseRoute('#/deck/pod-1'), ignored)).toBe('pod-1');
    expect(roomIdFor(parseRoute('#/'), ignored)).toBeNull();
  });
});

// A room keeps its chat from the lobby through every game it plays.
describe('a room’s chat', () => {
  it('is one key from the lobby through every game at every table', () => {
    const lobby = roomIdFor(parseRoute('#/room/r-cube-night'), null);
    expect(roomIdFor(parseRoute('#/match/m-000000000001'), 'r-cube-night')).toBe(lobby);
    expect(roomIdFor(parseRoute('#/match/m-000000000002'), 'r-cube-night')).toBe(lobby);
    expect(roomKeyFor(lobby!)).toBe('cardtable-r-cube-night');
  });
});
