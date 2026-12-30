// @vitest-environment jsdom
/*
 * The two things `RoomList.tsx` decides on its own (everything else is `rooms.test.ts`'s, which
 * this file does not duplicate):
 *
 *   - Create room offers exactly the hosted games the server lists for this caller, and only with
 *     Experimental features on; a friends-only one has no friends-only switch to choose, and no game
 *     offers the switch until a friend turns it on in Display;
 *   - the room list's own scroll telemetry (game-ui's `perf/scroll-watch.ts`) is still wired onto the list's
 *     real `<section>` — moved out of this file's own `useEffect` into `onSectionRef`
 *     (`@hadoku/game-ui/front/RoomFront.tsx`'s own escape hatch) during wave 120 §F, and a red
 *     claw run (`e2e/front-scroll-perf.spec.ts`) once caught it dropped entirely.
 */

import { DEFAULT_ROOM_SETTINGS, OPEN_ROOM_LOCKS } from '@hadoku/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { RoomList } from './RoomList.tsx';
import { roomsClient, type Fetch, type RoomView } from './api.ts';
import type { PingSource } from '@hadoku/game-ui/rooms/feed.ts';
import type { ScrollWatchHost } from '@hadoku/game-ui/perf/scroll-watch.ts';
import { prefsStub } from '@hadoku/game-ui/settings/prefs-stub.testing.ts';

afterEach(() => {
  cleanup();
  delete (globalThis as { __cardtableE2eToyGames?: boolean }).__cardtableE2eToyGames;
  prefsStub.reset();
  scrollWatch.hosts.length = 0;
  scrollWatch.stops.length = 0;
});

/**
 * `watchScroll` itself is `scroll-watch.test.ts`'s own — a fake host, every burst/idle/drop rule.
 * This file only has to prove `RoomList.tsx` still CALLS it, with a host that finds the real
 * section and stops it on unmount; mocked so a real scroll's timing (`IDLE_MS`, `MIN_SCROLL_MS`)
 * is never this file's problem.
 */
const scrollWatch = vi.hoisted(() => ({ hosts: [] as ScrollWatchHost[], stops: [] as ReturnType<typeof vi.fn>[] }));
vi.mock('@hadoku/game-ui/perf/scroll-watch.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@hadoku/game-ui/perf/scroll-watch.ts')>()),
  watchScroll: (host: ScrollWatchHost) => {
    scrollWatch.hosts.push(host);
    const stop = vi.fn();
    scrollWatch.stops.push(stop);
    return stop;
  },
}));

vi.mock('@wolffm/prefs-client/react', () => import('@hadoku/game-ui/settings/prefs-stub.testing.ts'));
vi.mock('@wolffm/prefs-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@wolffm/prefs-client')>()),
  whoami: () => Promise.resolve({ userId: 'u-alice', userType: 'friend' as const, name: 'Alice' }),
}));

const quietFeed: PingSource = { subscribe: () => () => undefined };

/** What `GET /api/external-games` answers: the games the server hosts for this caller, or a failure. */
let externalGames: { status: number; body: unknown } = { status: 200, body: { games: [] } };

function client() {
  const reply = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl: Fetch = async (url) => (String(url).endsWith('/external-games') ? reply(externalGames.status, externalGames.body) : reply(200, { rooms: [] }));
  return roomsClient(fetchImpl, '/cardtable/api/');
}

/** A well-formed `RoomView`, same shape `rooms.test.ts`'s own `room()` builds. */
const room = (over: Partial<RoomView> & { id: string; name: string }): RoomView => ({
  creator: 'http-a',
  leader: 'http-a',
  gameType: 'constructed-1v1',
  settings: { ...DEFAULT_ROOM_SETTINGS },
  locks: { ...OPEN_ROOM_LOCKS },
  you: { id: 'http-a', leader: true, ready: false },
  locked: false,
  members: [{ id: 'http-a', name: 'alice', joinedAt: '2026-09-19T00:00:00.000Z', ready: false }],
  seats: [],
  matchId: null,
  createdAt: '2026-09-19T00:00:00.000Z',
  tables: [],
  testing: false,
  scheduledFor: null,
  game: { format: '2011-02-13', mode: null, modeOptions: null, clientMode: 'builtin', draftStartedAt: null, pod: null },
  ...over,
});

const mount = () => render(createElement(RoomList, { client: client(), feed: quietFeed }));

describe('the external games on Create room, with Experimental features on', () => {
  afterEach(() => {
    externalGames = { status: 200, body: { games: [] } };
  });

  it('offers exactly the games the server lists for this caller, by the labels their manifests give', async () => {
    prefsStub.set({ experimental: true });
    externalGames = { status: 200, body: { games: [{ id: 'e2e-toy-relay', label: 'Toy Relay Game', embedSrc: '/e2e/toy-relay-embed.js', relay: true, friendsOnly: false }] } };
    mount();
    await screen.findByTestId('rooms-empty');
    fireEvent.click(screen.getByTestId('room-create-open'));
    const toy = await screen.findByTestId('room-create-type-e2e-toy-relay');
    expect(toy.closest('label')?.textContent).toContain('Toy Relay Game');
    // A game the server did not list is not offered.
    expect(screen.queryByTestId('room-create-type-bomberman')).toBeNull();
    expect(screen.getByTestId('room-create-type-challenge')).toBeTruthy();
  });

  it('offers a friend no friends-only switch until they turn Friends only rooms on in Display', async () => {
    prefsStub.set({ experimental: true });
    mount();
    await screen.findByTestId('rooms-empty');
    fireEvent.click(screen.getByTestId('room-create-open'));
    await screen.findByTestId('room-create-type-constructed-1v1');
    expect(screen.queryByTestId('room-create-friends-only')).toBeNull();
  });

  it('offers no friends-only switch for a game every room of which is friends-only already', async () => {
    prefsStub.set({ experimental: true, friendsOnlyRooms: true });
    externalGames = { status: 200, body: { games: [{ id: 'friends-game', label: 'Friends Game', embedSrc: '/games/friends-game/embed.js', relay: true, friendsOnly: true }] } };
    mount();
    await screen.findByTestId('rooms-empty');
    fireEvent.click(screen.getByTestId('room-create-open'));
    await screen.findByTestId('room-create-friends-only');
    fireEvent.click(await screen.findByTestId('room-create-type-friends-game'));
    await waitFor(() => expect(screen.queryByTestId('room-create-friends-only')).toBeNull());
  });

  it("offers Magic's own kinds and Challenge, and no external game, when the list cannot be loaded", async () => {
    prefsStub.set({ experimental: true });
    externalGames = { status: 500, body: { error: 'boom' } };
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mount();
    await screen.findByTestId('rooms-empty');
    fireEvent.click(screen.getByTestId('room-create-open'));
    await screen.findByTestId('room-create-type');
    await waitFor(() => expect(warned).toHaveBeenCalledWith('[rooms] external games not loaded:', 'Could not load the games: boom.'));
    expect(screen.getByTestId('room-create-type-challenge')).toBeTruthy();
    expect(screen.getByTestId('room-create-type-constructed-1v1')).toBeTruthy();
    expect(screen.queryByTestId('room-create-type-bomberman')).toBeNull();
  });
});

describe('the room list’s scroll telemetry', () => {
  it('attaches watchScroll to the real rooms section, and stops it when the list unmounts', async () => {
    const { unmount } = mount();
    await screen.findByTestId('rooms-empty');

    expect(scrollWatch.hosts).toHaveLength(1);
    const host = scrollWatch.hosts[0]!;
    const section = screen.getByTestId('rooms');
    // The host finds a scroll by whether its target is the section itself (or something inside
    // it) — the exact check base `RoomList.tsx` always made, `target.contains(section)`.
    expect(host.scrolls(section)).toBe(true);
    expect(host.scrolls(document.createElement('div'))).toBe(false);
    expect(host.rooms()).toBe(0);
    expect(host.ui).toBe(__HADOKU_UI_VERSION__);

    expect(scrollWatch.stops[0]).not.toHaveBeenCalled();
    unmount();
    expect(scrollWatch.stops[0]).toHaveBeenCalledTimes(1);
  });

  it('reports how many rooms are on screen, the latest read’s count', async () => {
    const fetchImpl: Fetch = async () => new Response(JSON.stringify({ rooms: [room({ id: 'r-a', name: 'A' })] }), { status: 200, headers: { 'content-type': 'application/json' } });
    render(createElement(RoomList, { client: roomsClient(fetchImpl, '/cardtable/api/'), feed: quietFeed }));
    await waitFor(() => expect(screen.getAllByTestId('room-row')).toHaveLength(1));
    expect(scrollWatch.hosts[0]!.rooms()).toBe(1);
  });
});

describe('a card’s colours', () => {
  it('are Magic’s, handed to RoomFront per row: one wash per format family, the same for the same family', async () => {
    const rooms = [room({ id: 'r-d1', name: 'D1', gameType: 'draft' }), room({ id: 'r-d2', name: 'D2', gameType: 'draft' }), room({ id: 'r-c', name: 'C' })];
    const fetchImpl: Fetch = async () => new Response(JSON.stringify({ rooms }), { status: 200, headers: { 'content-type': 'application/json' } });
    render(createElement(RoomList, { client: roomsClient(fetchImpl, '/cardtable/api/'), feed: quietFeed }));
    await waitFor(() => expect(screen.getAllByTestId('room-row')).toHaveLength(3));
    const tint = (id: string): string => document.querySelector<HTMLElement>(`[data-room-id="${id}"]`)!.style.getPropertyValue('--room-front-tint');
    expect(tint('r-d1')).not.toBe('');
    expect(tint('r-c')).not.toBe('');
    expect(tint('r-d1')).toBe(tint('r-d2'));
    expect(tint('r-d1')).not.toBe(tint('r-c'));
  });
});

describe('a card’s player count', () => {
  it('is its seated players alone for a tournament, which grows past its seats, and its seated players of seats for a duel', async () => {
    const podSeats = [{ memberId: 'http-a', name: 'alice' }, null, null, null, null, null, null, null];
    const pod = { phase: 'lobby' as const, seats: podSeats, round: 0, rounds: 0, results: [], standings: [], pairings: [], bye: null, drafters: [], built: [], personas: {}, plan: null, roundNames: null, verdict: null };
    const tournament = room({ id: 'r-t', name: 'T', gameType: 'draft', seats: ['http-a', null, null, null, null, null, null, null], game: { format: '2011-02-13', mode: null, modeOptions: null, clientMode: 'builtin', draftStartedAt: null, pod } });
    const duel = room({ id: 'r-1v1', name: 'Duel', seats: ['http-a', null], tables: [{ id: 't-00000001', players: [{ memberId: 'http-a', name: 'alice' }], matchId: null, series: { length: 1, wins: [0, 0], games: [], phase: 'seating' } }] });
    const fetchImpl: Fetch = async () => new Response(JSON.stringify({ rooms: [tournament, duel] }), { status: 200, headers: { 'content-type': 'application/json' } });
    render(createElement(RoomList, { client: roomsClient(fetchImpl, '/cardtable/api/'), feed: quietFeed }));
    await waitFor(() => expect(screen.getAllByTestId('room-row')).toHaveLength(2));
    // The count, after the seat icon's own title.
    const seats = (id: string): string => /[\d/]+$/.exec(document.querySelector(`[data-room-id="${id}"] [data-testid="room-seats"]`)!.textContent ?? '')?.[0] ?? '';
    expect(seats('r-t')).toBe('1');
    expect(seats('r-1v1')).toBe('1/2');
  });
});
