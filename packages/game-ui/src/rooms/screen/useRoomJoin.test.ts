// @vitest-environment jsdom
/*
 * A room screen's read of its room record and the join it makes: one join per attempt for a record
 * that does not name the viewer, the refusal mapped to the password gate or the server's words, an
 * older read never landing over a newer one, and a room that is gone said so. The core and the feed
 * are stubs the test answers by hand; nothing waits on a real timer.
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RoomViewBase } from '../game-setup.ts';
import type { RoomJoinOutcome } from '../room-core-client.ts';
import { joinRefusal, useRoomJoin, type RoomJoinOptions } from './useRoomJoin.ts';

const ROOM_ID = 'r-0123456789ab';

function room(members: string[], name = 'a room'): RoomViewBase {
  return { id: ROOM_ID, name, gameType: 'some-game', members: members.map((id) => ({ id, name: id })), seats: [null, null], you: { id: 'me', leader: false } };
}

/** A promise the test answers itself. */
interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {};
  let reject: (err: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A core whose every read and join waits for the test, and a feed whose pings the test sends. */
function stubs() {
  const reads: Deferred<RoomViewBase | null>[] = [];
  const joins: { password: string | undefined; answer: Deferred<RoomJoinOutcome<RoomViewBase>> }[] = [];
  const pings: (() => void)[] = [];
  const keys: string[] = [];
  const core: RoomJoinOptions<RoomViewBase>['core'] = {
    get: () => {
      const d = deferred<RoomViewBase | null>();
      reads.push(d);
      return d.promise;
    },
    join: (_roomId, password) => {
      const d = deferred<RoomJoinOutcome<RoomViewBase>>();
      joins.push({ password, answer: d });
      return d.promise;
    },
  };
  const feed: RoomJoinOptions<RoomViewBase>['feed'] = {
    follow: (target, refresh) => {
      keys.push(target === 'list' ? 'list' : target.room);
      pings.push(refresh);
      refresh();
      return () => pings.splice(pings.indexOf(refresh), 1);
    },
  };
  return { core, feed, reads, joins, keys, ping: () => pings.forEach((p) => p()) };
}

/** Let every answered promise's handlers run, and React render what they set. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('joinRefusal', () => {
  it('asks for the password on a refusal, says it was wrong when one was sent, waits out a rate limit, and keeps the server’s sentence', () => {
    expect(joinRefusal({ ok: false, reason: 'refused' }, '')).toEqual({ locked: 'need' });
    expect(joinRefusal({ ok: false, reason: 'refused' }, 'hunter2')).toEqual({ locked: 'wrong' });
    expect(joinRefusal({ ok: false, reason: 'rate-limited' }, '')).toEqual({ locked: 'rate-limited' });
    expect(joinRefusal({ ok: false, reason: 'error', message: 'Could not join: full.' }, '')).toEqual({ message: 'Could not join: full.' });
  });
});

describe('useRoomJoin', () => {
  it('joins a room that does not name the viewer once, reads again, and never joins again on later reads', async () => {
    const s = stubs();
    const { result } = renderHook(() => useRoomJoin(ROOM_ID, { core: s.core, feed: s.feed }));
    expect(result.current.resolved).toBe(false);
    expect(s.keys).toEqual([ROOM_ID]);

    s.reads[0]!.resolve(room(['alice']));
    await settle();
    expect(result.current.view?.members.map((m) => m.id)).toEqual(['alice']);
    expect(result.current.resolved).toBe(true);
    expect(s.joins.map((j) => j.password)).toEqual([undefined]);

    s.joins[0]!.answer.resolve({ ok: true, room: room(['alice', 'me']) });
    await settle();
    expect(s.reads).toHaveLength(2);
    // The re-read still lags the join: the attempt has joined already, so it does not join again.
    s.reads[1]!.resolve(room(['alice']));
    await settle();
    s.ping();
    s.reads[2]!.resolve(room(['alice']));
    await settle();
    expect(s.joins).toHaveLength(1);
    expect(result.current.settled).toBe(false);
  });

  it('does not join a room that names the viewer, nor one the host says it joins itself', async () => {
    const member = stubs();
    renderHook(() => useRoomJoin(ROOM_ID, { core: member.core, feed: member.feed }));
    member.reads[0]!.resolve(room(['alice', 'me']));
    await settle();
    expect(member.joins).toHaveLength(0);

    const hosted = stubs();
    const shouldJoin = vi.fn(() => false);
    renderHook(() => useRoomJoin(ROOM_ID, { core: hosted.core, feed: hosted.feed, shouldJoin }));
    hosted.reads[0]!.resolve(room(['alice']));
    await settle();
    expect(shouldJoin).toHaveBeenCalledTimes(1);
    expect(hosted.joins).toHaveLength(0);
  });

  it('follows the feed key it is given and hands each landed record to onRead', async () => {
    const s = stubs();
    const onRead = vi.fn();
    renderHook(() => useRoomJoin(ROOM_ID, { core: s.core, feed: s.feed, feedKey: `${ROOM_ID}:live`, onRead }));
    expect(s.keys).toEqual([`${ROOM_ID}:live`]);
    const first = room(['me']);
    s.reads[0]!.resolve(first);
    await settle();
    expect(onRead).toHaveBeenCalledWith(first);
  });

  it('a refused join with no password asks for one; the password submitted joins again, and a second refusal says it was wrong', async () => {
    const s = stubs();
    const { result } = renderHook(() => useRoomJoin(ROOM_ID, { core: s.core, feed: s.feed }));
    s.reads[0]!.resolve(room(['alice']));
    await settle();
    s.joins[0]!.answer.resolve({ ok: false, reason: 'refused' });
    await settle();
    expect(result.current.locked).toBe('need');
    expect(result.current.settled).toBe(true);
    // A locked room is not read again on every ping.
    s.ping();
    expect(s.reads).toHaveLength(1);

    act(() => result.current.setPassword('hunter2'));
    act(() => result.current.submitPassword());
    expect(result.current.locked).toBeNull();
    expect(result.current.attempt).toBe(1);
    expect(result.current.sentPassword).toBe('hunter2');
    s.reads[1]!.resolve(room(['alice']));
    await settle();
    expect(s.joins.map((j) => j.password)).toEqual([undefined, 'hunter2']);
    s.joins[1]!.answer.resolve({ ok: false, reason: 'refused' });
    await settle();
    expect(result.current.locked).toBe('wrong');
  });

  it('a rate-limited join waits it out, and any other refusal is the server’s sentence', async () => {
    const limited = stubs();
    const a = renderHook(() => useRoomJoin(ROOM_ID, { core: limited.core, feed: limited.feed }));
    limited.reads[0]!.resolve(room(['alice']));
    await settle();
    limited.joins[0]!.answer.resolve({ ok: false, reason: 'rate-limited' });
    await settle();
    expect(a.result.current.locked).toBe('rate-limited');

    const failed = stubs();
    const b = renderHook(() => useRoomJoin(ROOM_ID, { core: failed.core, feed: failed.feed }));
    failed.reads[0]!.resolve(room(['alice']));
    await settle();
    failed.joins[0]!.answer.resolve({ ok: false, reason: 'error', message: 'Could not join: the room is full.' });
    await settle();
    expect(b.result.current.locked).toBeNull();
    expect(b.result.current.joinError).toBe('Could not join: the room is full.');
    expect(b.result.current.settled).toBe(true);
  });

  it('drops a read that answers after a newer one was sent', async () => {
    const s = stubs();
    const { result } = renderHook(() => useRoomJoin(ROOM_ID, { core: s.core, feed: s.feed }));
    s.ping();
    expect(s.reads).toHaveLength(2);
    s.reads[1]!.resolve(room(['me'], 'newer'));
    await settle();
    s.reads[0]!.resolve(room(['me'], 'older'));
    await settle();
    expect(result.current.view?.name).toBe('newer');
  });

  it('reads again rather than land a read sent before one of the host’s own writes answered', async () => {
    const s = stubs();
    const { result } = renderHook(() => useRoomJoin(ROOM_ID, { core: s.core, feed: s.feed }));
    act(() => result.current.wrote(room(['me'], 'written')));
    s.reads[0]!.resolve(room(['me'], 'before the write'));
    await settle();
    expect(result.current.view?.name).toBe('written');
    expect(s.reads).toHaveLength(2);
    s.reads[1]!.resolve(room(['me'], 'after the write'));
    await settle();
    expect(result.current.view?.name).toBe('after the write');
  });

  it('a room that is not there any more resolves and calls onGone', async () => {
    const s = stubs();
    const onGone = vi.fn();
    const { result } = renderHook(() => useRoomJoin(ROOM_ID, { core: s.core, feed: s.feed, onGone }));
    s.reads[0]!.resolve(null);
    await settle();
    expect(onGone).toHaveBeenCalledTimes(1);
    expect(result.current.resolved).toBe(true);
    expect(result.current.view).toBeNull();
  });

  it('a read that fails still resolves, so the body is not hidden for good', async () => {
    const s = stubs();
    const { result } = renderHook(() => useRoomJoin(ROOM_ID, { core: s.core, feed: s.feed }));
    s.reads[0]!.reject(new Error('Could not reach the server.'));
    await settle();
    expect(result.current.resolved).toBe(true);
    expect(result.current.view).toBeNull();
  });

  it('draws a record the host already holds on the first render', () => {
    const s = stubs();
    const initial = room(['me'], 'warm');
    const { result } = renderHook(() => useRoomJoin(ROOM_ID, { core: s.core, feed: s.feed, initial }));
    expect(result.current.view).toBe(initial);
    expect(result.current.resolved).toBe(true);
  });

  it('a join the host sent on its own route: a lock raises the gate, anything else is handed back in words', () => {
    const s = stubs();
    const { result } = renderHook(() => useRoomJoin(ROOM_ID, { core: s.core, feed: s.feed }));
    let said: string | null = 'unset';
    act(() => {
      said = result.current.refuse({ ok: false, reason: 'error', message: 'Could not join: gone.' });
    });
    expect(said).toBe('Could not join: gone.');
    expect(result.current.locked).toBeNull();
    act(() => {
      said = result.current.refuse({ ok: false, reason: 'refused' });
    });
    expect(said).toBeNull();
    expect(result.current.locked).toBe('need');
  });
});
