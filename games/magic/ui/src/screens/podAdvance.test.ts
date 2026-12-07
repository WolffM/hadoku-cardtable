// @vitest-environment jsdom
/*
 * A finished draft goes straight to the deck builder, and the builder carries
 * the pod's `building` phase until rounds start.
 *
 * `PodScreen` is driven over a stub draft transport (the same three methods
 * `draft/socket.test.ts` uses) and a stub `PodSource`, so the draft's own
 * payloads and the room's pod phase arrive exactly when a case says. The
 * payloads are the committed fixture `seat0-pack1-pick2.json`; "complete" is
 * that same seat with its pack gone and `complete: true`, the server's word that
 * the draft is over (it sends one on every view).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetMatchesFollowed } from '../play/live/matchStart.ts';
import { createElement } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { DRAFT_CHANNEL, stateMessage, type DraftView } from '@hadoku/shared';

import { loadFixtures } from '../draft/fixtures.ts';
import type { DraftTransport } from '../draft/socket.ts';
import type { DeckStoreClient } from '../deck/deckStore.ts';
import { PodScreen } from './PodScreen.tsx';
import { DeckScreen } from './DeckScreen.tsx';
import { currentRoute, navigate } from '@hadoku/game-ui/screens/route.ts';
import type { PodContext, PodSource } from './pod/client.ts';
import { POD_SEATS, type PodView } from './pod/wire.ts';

const ROOM = 'r-pod';

afterEach(() => {
  forgetMatchesFollowed();
  cleanup();
  vi.restoreAllMocks();
  globalThis.location.hash = '';
});

/* ── the draft socket ─────────────────────────────────────────────────── */

function stubTransport() {
  const handlers = new Map<string, ((payload: unknown) => void)[]>();
  const transport: DraftTransport = {
    on(event, handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    emit() {},
    disconnect() {},
  };
  const send = (view: DraftView) => {
    act(() => {
      for (const h of handlers.get(DRAFT_CHANNEL.serverToClient) ?? []) h(stateMessage(view));
    });
  };
  return { make: () => transport, send };
}

const MID = loadFixtures()[1]!;

/** Seat 0, every pick made: no pack, and the server says the draft is over. */
function complete(seq = MID.seq + 1): DraftView {
  if (MID.viewer.kind !== 'seat') throw new Error('fixture is not a seat');
  const seatId = MID.viewer.seatId;
  const pool = MID.viewer.pack.slice(0, 3);
  const seats = MID.seats.map((s) => (s.id === seatId ? { ...s, pickedCount: pool.length } : s));
  return { ...MID, seq, packCount: 1, packSize: pool.length, waitingOn: [], complete: true, seats, viewer: { ...MID.viewer, pack: [], pool } };
}

/* ── the room's pod phase ─────────────────────────────────────────────── */

function stubPodSource() {
  const readers = new Set<(ctx: PodContext) => void>();
  const source: PodSource = {
    follow(_roomId, onRead) {
      readers.add(onRead);
      return () => readers.delete(onRead);
    },
  };
  const read = (ctx: PodContext) => {
    act(() => {
      for (const r of readers) r(ctx);
    });
  };
  return { source, read };
}

function pod(over: Partial<PodView>): PodView {
  return {
    phase: 'building',
    seats: Array.from({ length: POD_SEATS }, () => null),
    round: 0,
    rounds: 2,
    results: [],
    standings: [],
    pairings: [],
    bye: null,
    drafters: [],
    built: [],
    personas: {},
    // wave 73 §A step 6: PodView gains these three. Minimal valid default only
    // — B's own lane fills in the real picker/verdict fixtures on rebase.
    plan: { rounds: [{ kind: 'cube', cubeId: 'default' }, { kind: 'cube', cubeId: 'default' }, { kind: 'cube', cubeId: 'default' }] },
    roundNames: ['Test Cube', 'Test Cube', 'Test Cube'],
    verdict: null,
    ...over,
  };
}

const MY_PAIRING = { tableId: 't-1', players: ['u-alice', 'u-bob'] as [string, string] };

function myTable(over: Partial<PodContext['tables'][number]> = {}): PodContext['tables'][number] {
  return {
    id: 't-1',
    players: [
      { memberId: 'u-alice', name: 'Alice' },
      { memberId: 'u-bob', name: 'Bob' },
    ],
    matchId: null,
    series: { length: 3, wins: [0, 0], games: [], phase: 'seating' },
    ...over,
  };
}

const ctxOf = (p: PodView | null, tables: PodContext['tables'] = []): PodContext => ({
  pod: p,
  tables,
  games: {},
  away: {},
  names: { 'u-alice': 'Alice', 'u-bob': 'Bob' },
  members: [],
  leaderId: '',
  avatars: {},
  me: 'u-alice',
  name: 'Cube night',
  leader: false,
  gone: false,
});

/* ── PodScreen ───────────────────────────────────────────────────────── */

/** The hub, or with `tableId` that table's page (`Screen.tsx` passes the route's). */
function mountPod(tableId?: string) {
  navigate({ kind: 'room', roomId: ROOM, tableId });
  const draft = stubTransport();
  const room = stubPodSource();
  render(createElement(PodScreen, { draftId: ROOM, tableId, makeTransport: draft.make, podSource: room.source }));
  return { draft, room };
}

const route = () => currentRoute();
const BUILDER = { kind: 'deck', draftId: ROOM };

describe('a finished draft goes straight to the builder', () => {
  it('on the last pick, with no press and no screen in between', () => {
    const { draft, room } = mountPod();
    room.read(ctxOf(pod({ phase: 'drafting' })));
    draft.send(MID);
    expect(route()).toEqual({ kind: 'room', roomId: ROOM });
    expect(screen.getByTestId('pod')).toBeTruthy();

    draft.send(complete());
    expect(route()).toEqual(BUILDER);
  });

  it('on a reload of a room whose draft is already over for you', () => {
    const { draft, room } = mountPod();
    draft.send(complete());
    room.read(ctxOf(pod({ phase: 'building' })));
    expect(route()).toEqual(BUILDER);
  });

  it('while the other humans are still drafting', () => {
    const { draft, room } = mountPod();
    room.read(ctxOf(pod({ phase: 'drafting' })));
    draft.send(complete());
    expect(route()).toEqual(BUILDER);
  });

  it('when the room has no pod to read', () => {
    const { draft, room } = mountPod();
    draft.send(complete());
    room.read(ctxOf(null));
    expect(route()).toEqual(BUILDER);
  });

  it('replaces the pod in history, so Back from the builder does not bounce', () => {
    const { draft, room } = mountPod();
    const depth = globalThis.history.length;
    room.read(ctxOf(pod({ phase: 'building' })));
    draft.send(complete());
    expect(route()).toEqual(BUILDER);
    expect(globalThis.history.length).toBe(depth);
  });

  it('waits for the room’s first read before deciding', () => {
    const { draft, room } = mountPod();
    draft.send(complete());
    expect(route()).toEqual({ kind: 'room', roomId: ROOM });
    room.read(ctxOf(pod({ phase: 'building' })));
    expect(route()).toEqual(BUILDER);
  });

  it('stays on the pod once my deck is in and it is playing rounds, and shows the tables', () => {
    const { draft, room } = mountPod();
    room.read(ctxOf(pod({ phase: 'rounds', round: 1, built: ['u-alice'] })));
    draft.send(complete());
    expect(route()).toEqual({ kind: 'room', roomId: ROOM });
    expect(screen.getByTestId('pod-rounds')).toBeTruthy();
  });

  it('stays on the pod once it is done, and shows the final standings', () => {
    const { draft, room } = mountPod();
    room.read(ctxOf(pod({ phase: 'done', round: 2 })));
    draft.send(complete());
    expect(route()).toEqual({ kind: 'room', roomId: ROOM });
    expect(screen.getByTestId('pod-final')).toBeTruthy();
  });

  // The operator, 2026-11-20: "you can do match pairing even when people are still building".
  it('sends a drafter whose deck is not in to the builder though round 1 is already dealt', () => {
    const { draft, room } = mountPod();
    draft.send(complete());
    room.read(ctxOf(pod({ phase: 'rounds', round: 1, drafters: ['u-alice', 'u-bob'], built: ['u-bob'] })));
    expect(route()).toEqual(BUILDER);
  });

  // The operator, 2026-10-20: "ideally it brings me to the game lobby until my opponent is ready".
  it('keeps a drafter who has pressed Play on the rounds — the bracket, who is still building, the way back to the deck', () => {
    const { draft, room } = mountPod();
    draft.send(complete());
    // In the rounds the drafters are every entrant, the bots too: each built as it drafted, and none gets a pill.
    room.read(ctxOf(pod({ phase: 'rounds', round: 1, drafters: ['u-alice', 'u-bob', 'ai:2'], built: ['u-alice', 'ai:2'] })));
    expect(route()).toEqual({ kind: 'room', roomId: ROOM });
    expect(screen.getByTestId('pod-rounds')).toBeTruthy();
    expect(screen.getByTestId('pod-built').querySelectorAll('li')).toHaveLength(2);
    expect(screen.getByTestId('pod-built-u-alice').hasAttribute('data-built')).toBe(true);
    expect(screen.getByTestId('pod-built-u-bob').hasAttribute('data-built')).toBe(false);
    expect(screen.getByTestId('pod-edit-deck').getAttribute('href')).toBe('#/deck/' + ROOM);

    // Bob's Play: everyone is in, and the strip goes.
    room.read(ctxOf(pod({ phase: 'rounds', round: 1, drafters: ['u-alice', 'u-bob'], built: ['u-alice', 'u-bob'] })));
    expect(route()).toEqual({ kind: 'room', roomId: ROOM });
    expect(screen.getByTestId('pod-rounds')).toBeTruthy();
    expect(screen.queryByTestId('pod-building')).toBeNull();
  });

  // The operator's playtest, 2026-11-28: no way to see your own deck in the lobby; 2026-11-29: "should just be the deck editor".
  it('has Deck in the room’s bar once my deck is in, opening the builder even while my game is under way', () => {
    const { draft, room } = mountPod();
    draft.send(complete());
    room.read(ctxOf(pod({ phase: 'rounds', round: 1, drafters: ['u-alice', 'u-bob'], built: ['u-bob'] })));
    expect(screen.queryByTestId('room-my-deck'), 'not before my Play').toBeNull();
    room.read(ctxOf(pod({ phase: 'rounds', round: 1, drafters: ['u-alice', 'u-bob'], built: ['u-alice', 'u-bob'], pairings: [MY_PAIRING] }), [myTable({ matchId: 'm-000000000001' })]));
    act(() => screen.getByTestId('room-my-deck').click());
    expect(route()).toEqual(BUILDER);
    expect(screen.queryByTestId('deck-peek')).toBeNull();
  });

  // The operator, 2026-11-29 (Lilsuc readied their unbuilt pool): decks editable in the lobby until the game starts.
  it('offers Edit deck in the hub until my table starts its series, and not after', () => {
    const { draft, room } = mountPod();
    draft.send(complete());
    const rounds = pod({ phase: 'rounds', round: 1, drafters: ['u-alice', 'u-bob', 'u-carol'], built: ['u-alice', 'u-bob'], pairings: [MY_PAIRING] });
    room.read(ctxOf(rounds, [myTable()]));
    expect(screen.getByTestId('pod-edit-deck').getAttribute('href')).toBe('#/deck/' + ROOM);
    // Carol is still building, but my game has started: no way into a builder whose Play would change nothing.
    room.read(ctxOf(rounds, [myTable({ matchId: 'm-000000000001' })]));
    expect(screen.queryByTestId('pod-edit-deck')).toBeNull();
    expect(screen.getByTestId('pod-building')).toBeTruthy();
    // Between games of the series as well: only sideboarding moves its decks.
    room.read(ctxOf(rounds, [myTable({ series: { length: 3, wins: [1, 0], games: [{ matchId: 'm-000000000001', winner: 0 }], phase: 'sideboarding' } })]));
    expect(screen.queryByTestId('pod-edit-deck')).toBeNull();
  });

  // The operator, 2026-11-29: deck edits between matches are a room setting, on by default.
  it('offers Edit deck again before my next match, and with deck edits off neither Edit deck nor a builder behind Deck once I have played', () => {
    const { draft, room } = mountPod();
    draft.send(complete());
    const round2 = pod({
      phase: 'rounds',
      round: 2,
      drafters: ['u-alice', 'u-bob'],
      built: ['u-alice', 'u-bob'],
      pairings: [MY_PAIRING],
      results: [{ round: 1, playerA: 'u-alice', playerB: 'u-bob', gamesA: 2, gamesB: 0 }],
    });
    room.read(ctxOf(round2, [myTable()]));
    expect(screen.getByTestId('pod-edit-deck'), 'on: my next match has not started').toBeTruthy();
    room.read({ ...ctxOf(round2, [myTable()]), deckEdits: false });
    expect(screen.queryByTestId('pod-edit-deck'), 'off: I have played, my deck is the event’s').toBeNull();
    const peek = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 404 }));
    act(() => screen.getByTestId('room-my-deck').click());
    expect(route(), 'Deck is the read-only peek, not the builder').not.toEqual(BUILDER);
    expect(peek, 'the peek asks for my deck').toHaveBeenCalled();
    // A bye is not a game: before my first one the deck I bring is still mine to change.
    const afterBye = pod({ ...round2, results: [{ round: 1, playerA: 'u-alice', playerB: null, gamesA: 2, gamesB: 0 }] });
    room.read({ ...ctxOf(afterBye, [myTable()]), deckEdits: false });
    expect(screen.getByTestId('pod-edit-deck')).toBeTruthy();
  });

  it('does not move a drafter who still has picks to make', () => {
    const { draft, room } = mountPod();
    room.read(ctxOf(pod({ phase: 'drafting' })));
    draft.send(MID);
    expect(route()).toEqual({ kind: 'room', roomId: ROOM });
  });
});

/* ── until the table arrives (the operator, 2026-10-20: "so i dont see the page change so many times") ── */

describe('entering a pod before its table has arrived', () => {
  it('draws the draft’s own layout as a skeleton, the room’s bar already in its side column, and no words', () => {
    const { draft, room } = mountPod();
    room.read(ctxOf(pod({ phase: 'drafting' })));
    const waiting = screen.getByTestId('pod-waiting');
    expect(waiting.textContent).not.toMatch(/joining|waiting/i);
    // The pack face down, the picks' header, and the pod's ring of faces (`DraftSkeleton`).
    for (const part of ['pack', 'pool-head', 'seats', 'face-0']) expect(waiting.querySelector(`[data-skeleton="${part}"]`), part).not.toBeNull();
    expect(screen.getByTestId('pod-seats').closest('.draft__aside'), 'the bar is where the draft puts it').not.toBeNull();
    expect(document.querySelector('header.pod__bar'), 'nothing on top to move away').toBeNull();

    draft.send(MID);
    expect(screen.queryByTestId('pod-waiting')).toBeNull();
    expect(screen.getByTestId('pod-seats').closest('.draft__aside'), 'the bar has not moved').not.toBeNull();
  });

  // A playtester, 2026-10-20: a member who never drafted opened the room in rounds and got nothing.
  it('draws the rounds from the room alone — a member with no drafted pool watches them too', () => {
    const { room } = mountPod();
    room.read(ctxOf(pod({ phase: 'rounds', round: 1, rounds: 3 })));
    expect(screen.queryByTestId('pod-waiting')).toBeNull();
    expect(screen.getAllByTestId('pod-bracket-round')).toHaveLength(3);
    expect(document.querySelector('header.pod__bar')).not.toBeNull();
  });
});

/* ── spectators (the operator, 2026-10-21: "i like showing that there are spectators in the draft process") ── */

describe('the pod names its spectators', () => {
  const members = [
    { id: 'u-alice', name: 'Alice' },
    { id: 'u-bob', name: 'Bob' },
    { id: 'u-carol', name: 'Carol' },
  ];
  // Past the lobby the server sends every seat empty and the players as `drafters`.
  const spectated = (phase: PodView['phase']) => ({ ...ctxOf(pod({ phase, round: 1, drafters: ['u-alice', 'u-bob'] })), members, leaderId: 'u-carol' });
  const named = () => screen.getAllByTestId('pod-spectator').map((r) => r.dataset['member']);

  it('while drafting: each member who is not a drafter, the owner with the crown', () => {
    const { draft, room } = mountPod();
    room.read(spectated('drafting'));
    draft.send(MID);
    expect(named()).toEqual(['u-carol']);
    expect(screen.getByTestId('pod-spectator').querySelector('.tables__crown'), 'the room owner wears the crown').not.toBeNull();
  });

  // The operator, 2026-11-02: "why is my name with a crown showing below the matches?" The chat says who is in the room.
  it('names nobody under the bracket once the rounds are on', () => {
    const { room } = mountPod();
    room.read(spectated('rounds'));
    expect(screen.getAllByTestId('pod-bracket-round').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('pod-spectators')).toBeNull();
  });

  it('draws nothing while nobody is watching', () => {
    const { room } = mountPod();
    room.read({ ...spectated('rounds'), members: members.slice(0, 2) });
    expect(screen.getAllByTestId('pod-bracket-round').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('pod-spectators')).toBeNull();
  });
});

/* ── into the game, with nobody pressing anything ───────────────────── */

describe('in rounds, my table is lit on the bracket for my press, and it starts by itself on its own page', () => {
  const myTable = { id: 't-2', players: [{ seat: 0 as const, memberId: 'u-alice', name: 'Alice' }], matchId: null, series: { length: 3 as const, wins: [0, 0] as [number, number], games: [], phase: 'seating' as const } };
  const roomsDefault = { ...myTable, id: 't-1', players: [] };

  /**
   * The server's own `you.id`, not whoami: an admin session's whoami id is
   * not its member id, and on 2026-10-19 (r-25e3eb4baa00) the table was
   * never found and the AI game never started.
   */
  it('finds my table by the room’s own id for me and lights it on the hub, which moves me nowhere and starts nothing', () => {
    const posts: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (init?.method === 'POST') posts.push(String(input));
      return new Promise(() => {});
    });
    const { draft, room } = mountPod();
    draft.send(complete());
    room.read(ctxOf(pod({ phase: 'rounds', round: 1, rounds: 1, pairings: [{ tableId: 't-2', players: ['u-alice', 'ai'] }], built: ['u-alice'] }), [roomsDefault, myTable]));
    expect(route()).toEqual({ kind: 'room', roomId: ROOM });
    const lit = screen.getAllByTestId('pod-tables-row').filter((row) => row.dataset.call !== undefined);
    expect(lit.map((row) => row.dataset.tableId)).toEqual(['t-2']);
    expect(posts).toEqual([]);
  });

  it('starts the AI game on my table’s page', async () => {
    const posts: { url: string; body: string }[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      posts.push({ url: String(input), body: String(init?.body ?? '') });
      return Promise.resolve(new Response(JSON.stringify({ matchId: 'm-000000000001' }), { status: 201 }));
    });
    const { draft, room } = mountPod('t-2');
    draft.send(complete());
    room.read(ctxOf(pod({ phase: 'rounds', round: 1, rounds: 1, pairings: [{ tableId: 't-2', players: ['u-alice', 'ai'] }], built: ['u-alice'] }), [roomsDefault, myTable]));
    expect(screen.getByTestId('table-page').dataset.tableId).toBe('t-2');
    await vi.waitFor(() => expect(posts.some((p) => p.url.endsWith('/play/matches'))).toBe(true));
    expect(JSON.parse(posts.find((p) => p.url.endsWith('/play/matches'))!.body)).toEqual({ room: ROOM, bot: true, table: 't-2' });
  });

  it('sends a page for a table the room does not have back to the hub', () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
    const { draft, room } = mountPod('t-9');
    draft.send(complete());
    room.read(ctxOf(pod({ phase: 'rounds', round: 1, rounds: 1, built: ['u-alice'] }), [myTable]));
    expect(route()).toEqual({ kind: 'room', roomId: ROOM });
  });

  it('lists only the pod’s own tables, not the room’s unused first table', () => {
    const { draft, room } = mountPod();
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
    draft.send(complete());
    room.read(ctxOf(pod({ phase: 'rounds', round: 1, rounds: 1, pairings: [{ tableId: 't-2', players: ['u-alice', 'ai'] }], built: ['u-alice'] }), [roomsDefault, myTable]));
    expect(screen.getAllByTestId('pod-tables-row').map((r) => r.dataset.tableId)).toEqual(['t-2']);
  });
});

/* ── coming back to the room mid-series (the rejoin audit, 2026-10-19) ── */

describe('my table’s page is where a player comes back to', () => {
  const series = (phase: 'seating' | 'playing' | 'sideboarding' | 'done', games: { matchId: string; winner: 0 | 1 | null }[] = []) => ({
    length: 3 as const,
    wins: [0, games.length] as [number, number],
    games,
    phase,
  });
  const players = [
    { seat: 0 as const, memberId: 'u-alice', name: 'Alice' },
    { seat: 1 as const, memberId: 'u-bob', name: 'Bob' },
  ];
  const rounds = (tableId: string) => pod({ phase: 'rounds', round: 2, rounds: 2, pairings: [{ tableId, players: ['u-alice', 'u-bob'] }], built: ['u-alice'] });

  it('between games my table’s page holds no sideboard and starts nothing: one button, whose way on is the sideboard’s own full screen', () => {
    const asked: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      asked.push(`${init?.method ?? 'GET'} ${String(input)}`);
      return new Promise(() => {});
    });
    const { draft, room } = mountPod('t-2');
    draft.send(complete());
    room.read(ctxOf(rounds('t-2'), [{ id: 't-2', players, matchId: null, series: series('sideboarding', [{ matchId: 'm-000000000001', winner: 1 }]) }]));
    expect(screen.queryByTestId('table-sideboard')).toBeNull();
    expect(screen.queryByTestId('sideboard-step')).toBeNull();
    expect(screen.getAllByTestId('table-match-link')).toHaveLength(1);
    expect(screen.getByTestId('table-match-link').textContent).toBe('Sideboard');
    expect(screen.getByTestId('table-match-link').getAttribute('href')).toBe(`#/room/${ROOM}/table/t-2/sideboard`);
    expect(asked.some((a) => a.endsWith('/play/matches'))).toBe(false);
  });

  it('my table’s next game waits for my press on a page drawn afresh, which remembers nothing: the room’s record says I have not been at it', () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
    const game1 = [{ matchId: 'm-000000000001', winner: 1 as const }];
    const matchId = 'm-000000000008';
    const mounted = mountPod('t-2');
    mounted.draft.send(complete());
    mounted.room.read(ctxOf(rounds('t-2'), [{ id: 't-2', players, matchId, series: series('playing', game1) }]));
    expect(route()).not.toEqual({ kind: 'match', matchId });
    expect(screen.getAllByTestId('table-match-link')).toHaveLength(1);
    expect(screen.getByTestId('table-match-link').textContent).toBe('Enter game');
    act(() => screen.getByTestId('table-match-link').click());
    expect(route()).toEqual({ kind: 'match', matchId });
  });

  it('a leader’s Reset game is entered by my press too: the card names the fresh game', () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
    const game1 = [{ matchId: 'm-000000000001', winner: 1 as const }];
    const mounted = mountPod('t-2');
    mounted.draft.send(complete());
    mounted.room.read(ctxOf(rounds('t-2'), [{ id: 't-2', players, matchId: 'm-000000000008', series: series('playing', game1) }]));
    mounted.room.read(ctxOf(rounds('t-2'), [{ id: 't-2', players, matchId: 'm-000000000009', series: series('playing', game1) }]));
    expect(route().kind).toBe('room');
    expect(screen.getByTestId('table-match-link').getAttribute('href')).toBe('#/match/m-000000000009');
  });

  it('starts my game again when it died mid-series (`playing`, no match)', async () => {
    const posts: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = String(input);
      if (init?.method === 'POST') posts.push(url);
      if (url.endsWith('/ready')) return Promise.resolve(new Response(JSON.stringify({ room: { id: ROOM, name: 'Pod', gameType: 'draft', matchId: null, seats: 2 }, you: { player: true, leader: false }, players: [] }), { status: 200 }));
      return Promise.resolve(new Response(JSON.stringify({ matchId: 'm-000000000003' }), { status: 201 }));
    });
    const { draft, room } = mountPod('t-2');
    draft.send(complete());
    room.read(ctxOf(rounds('t-2'), [{ id: 't-2', players, matchId: null, series: series('playing', [{ matchId: 'm-000000000001', winner: 0 }]) }]));
    await vi.waitFor(() => expect(posts.some((u) => u.endsWith('/play/matches'))).toBe(true));
  });

  it('never carries me into my game: my table’s page and the hub’s card both say Enter game until I have been at it, then Return to game', () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
    const live = { id: 't-2', players, matchId: 'm-000000000007', series: series('playing') };
    const game = (entered: [boolean, boolean]) => ({ 't-2': { decks: [null, null] as [null, null], live: null, entered } });
    let mounted = mountPod('t-2');
    mounted.draft.send(complete());
    mounted.room.read({ ...ctxOf(rounds('t-2'), [live]), games: game([false, false]) });
    expect(route()).toEqual({ kind: 'room', roomId: ROOM, tableId: 't-2' });
    expect(screen.getByTestId('table-match-link').textContent).toBe('Enter game');
    cleanup();
    mounted = mountPod();
    mounted.draft.send(complete());
    mounted.room.read({ ...ctxOf(rounds('t-2'), [live]), games: game([false, false]) });
    expect(screen.getByTestId('pod-tables-play').textContent).toBe('Enter game');
    expect(screen.getByTestId('pod-tables-play').getAttribute('href')).toBe('#/match/m-000000000007');
    mounted.room.read({ ...ctxOf(rounds('t-2'), [live]), games: game([true, false]) });
    expect(screen.getByTestId('pod-tables-play').textContent).toBe('Return to game');
  });

  it('a watcher’s table page stays too: its card is Watch', () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
    const others = [
      { seat: 0 as const, memberId: 'u-bob', name: 'Bob' },
      { seat: 1 as const, memberId: 'u-carol', name: 'Carol' },
    ];
    const { room } = mountPod('t-4');
    room.read(ctxOf(pod({ phase: 'rounds', round: 1, rounds: 2, pairings: [{ tableId: 't-4', players: ['u-bob', 'u-carol'] }] }), [{ id: 't-4', players: others, matchId: 'm-000000000008', series: series('playing') }]));
    expect(route().kind).toBe('room');
    expect(screen.getByTestId('table-match-link').textContent).toBe('Watch');
    expect(screen.getByTestId('table-match-link').getAttribute('href')).toBe('#/match/m-000000000008');
  });

  it('keeps every table the pod has played at in its round: earlier ones finished, this round live', () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
    const { draft, room } = mountPod();
    draft.send(complete());
    const earlier = { id: 't-1', players, matchId: null, series: series('done', [{ matchId: 'm-a', winner: 0 }, { matchId: 'm-b', winner: 0 }]) };
    const now = { id: 't-3', players, matchId: 'm-000000000009', series: series('playing') };
    const results = [{ round: 1, playerA: 'u-alice', playerB: 'u-bob', gamesA: 2, gamesB: 0 }];
    room.read(ctxOf({ ...rounds('t-3'), results }, [{ id: 't-0', players: [], matchId: null, series: series('seating') }, earlier, now]));
    const rows = screen.getAllByTestId('pod-tables-row');
    expect(rows.map((r) => [r.dataset.tableId, r.dataset.phase])).toEqual([
      ['t-1', 'done'],
      ['t-3', 'playing'],
    ]);
    expect(screen.getAllByTestId('pod-bracket-round').map((r) => r.dataset.state)).toEqual(['past', 'now']);
  });

  it('keeps the tables beside the final standings once the pod is done', () => {
    const { draft, room } = mountPod();
    draft.send(complete());
    const earlier = { id: 't-1', players, matchId: null, series: series('done', [{ matchId: 'm-a', winner: 0 }]) };
    room.read(ctxOf(pod({ phase: 'done', round: 3, rounds: 2, results: [{ round: 1, playerA: 'u-alice', playerB: 'u-bob', gamesA: 1, gamesB: 0 }] }), [earlier]));
    expect(screen.getByTestId('pod-final')).toBeTruthy();
    expect(screen.getAllByTestId('pod-tables-row').map((r) => r.dataset.tableId)).toEqual(['t-1']);
  });
});

/* ── DeckScreen carries `building` ───────────────────────────────────── */

/** The pool never arrives: these cases are about the pod panel above the editor, not the editor. */
const store: DeckStoreClient = {
  mine: () => new Promise(() => {}),
  save: () => new Promise(() => {}),
};

function mountDeck() {
  navigate({ kind: 'deck', draftId: ROOM });
  const room = stubPodSource();
  render(createElement(DeckScreen, { draftId: ROOM, store, podSource: room.source }));
  return room;
}

describe('the builder carries the pod’s building phase', () => {
  it('shows who has built and who is still building', () => {
    const room = mountDeck();
    room.read(ctxOf(pod({ drafters: ['u-alice', 'u-bob'], built: ['u-alice'] })));
    expect(screen.getByTestId('pod-built-u-alice').dataset.built).toBe('');
    expect(screen.getByTestId('pod-built-u-bob').dataset.built).toBeUndefined();
    expect(screen.getByTestId('pod-built-u-alice-pill').textContent).toContain('Alice — ready');
    expect(screen.getByTestId('pod-built-u-bob-pill').textContent).toContain('Bob — building');
  });

  it('has no Start round 1 for anyone — the last drafter’s Play deals it', () => {
    const room = mountDeck();
    room.read(ctxOf(pod({ drafters: ['u-alice', 'u-bob'], built: ['u-alice', 'u-bob'] })));
    expect(screen.getByTestId('pod-building')).toBeTruthy();
    expect(screen.queryByTestId('pod-start-rounds')).toBeNull();
  });

  // The operator, 2026-11-28: the builder shifted down when the pills arrived. My pool fills before the
  // last seats pick, so the builder is up while the pod still drafts: the strip's row is there anyway.
  it('holds the strip’s row, with no pills, before the first read and while the last seats pick', () => {
    const room = mountDeck();
    const held = (): void => {
      expect(screen.getByTestId('pod-built').querySelectorAll('[data-testid^="pod-built-u-"]')).toHaveLength(0);
      expect(screen.getByTestId('pod-built-standin').closest('li')?.getAttribute('aria-hidden')).toBe('true');
    };
    held();
    room.read(ctxOf(pod({ phase: 'drafting', drafters: ['u-alice'] })));
    held();
    expect(route()).toEqual(BUILDER);
    room.read(ctxOf(pod({ drafters: ['u-alice', 'u-bob'], built: [] })));
    expect(screen.queryByTestId('pod-built-standin')).toBeNull();
    expect(screen.getByTestId('pod-built-u-bob-pill').textContent).toContain('Bob — building');
  });

  // Round 1 is dealt as the draft ends: the strip is there from the first read, never added under the build.
  it('keeps the strip and the build once rounds are dealt, and hands the drafter back to the room once the pod is over', () => {
    const room = mountDeck();
    room.read(ctxOf(pod({ phase: 'rounds', round: 1, drafters: ['u-alice', 'u-bob'], built: [] })));
    expect(route()).toEqual(BUILDER);
    expect(screen.getByTestId('pod-built-u-bob-pill').textContent).toContain('Bob — building');
    room.read(ctxOf(pod({ phase: 'rounds', round: 1, drafters: ['u-alice', 'u-bob'], built: ['u-bob'] })));
    expect(route()).toEqual(BUILDER);
    expect(screen.getByTestId('pod-built-u-bob-pill').textContent).toContain('Bob — ready');
    room.read(ctxOf(pod({ phase: 'done', round: 2, drafters: ['u-alice', 'u-bob'], built: ['u-alice', 'u-bob'] })));
    expect(route()).toEqual({ kind: 'room', roomId: ROOM });
  });
});
