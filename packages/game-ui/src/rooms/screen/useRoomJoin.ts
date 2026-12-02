/*
 * A room screen's own read of its room record, and the join that makes the viewer a member.
 *
 * The record is read on the room's feed (`../feed.ts`): once when the screen starts following, then
 * on every ping. Two reads close together can answer out of order, so a read lands only if no newer
 * one was sent after it, and a read sent before one of the screen's own writes answered is sent
 * again rather than landed (`wrote`): an older answer never puts older state back.
 *
 * `GET /api/rooms/:id` answers any caller, member or not, so a refusal never says "join me". What
 * says it is the member list not naming `you.id` yet: true for a fresh invite link, false forever
 * after a join lands one. The hook then joins, at most once per attempt, with the password the
 * attempt carries, and reads again. A refused join stops the reads: retrying a locked room on every
 * ping is a rate-limit trip and a password guessing loop nobody asked for. Submitting a password is
 * the next attempt.
 *
 * What a game knows that the platform does not arrives as options: the feed key a game's live
 * changes ping on (`feedKey`), which rooms this read joins at all (`shouldJoin`; a host with its own
 * joining route says no for its own types), what to do with each record (`onRead`) and when the room
 * is gone (`onGone`). One room per mount: a host showing another room mounts the hook again.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { messageOf } from '../../load.ts';
import type { RoomFeed } from '../feed.ts';
import type { RoomViewBase } from '../game-setup.ts';
import type { RoomCoreClient, RoomJoinOutcome } from '../room-core-client.ts';

/** Why the room's password gate is up: none was sent, the one sent was refused, or too many were. */
export type RoomLock = 'need' | 'wrong' | 'rate-limited';

/** A join that did not go through. */
export type RoomJoinRefused = Exclude<RoomJoinOutcome<unknown>, { ok: true }>;

/**
 * Where a refused join leaves the room's screen. room-core refuses a wrong password and a missing room
 * with the same answer, on purpose, so both ask for the password: `need` when none was sent, `wrong`
 * when one was. An invite link that meets a locked room must not send its follower back to the list.
 * A rate limit waits; anything else is the server's own sentence.
 */
export function joinRefusal(join: RoomJoinRefused, password: string): { locked: RoomLock } | { message: string } {
  if (join.reason === 'refused') return { locked: password === '' ? 'need' : 'wrong' };
  if (join.reason === 'rate-limited') return { locked: 'rate-limited' };
  return { message: join.message };
}

export interface RoomJoinOptions<R extends RoomViewBase> {
  core: Pick<RoomCoreClient<R>, 'get' | 'join'>;
  feed: Pick<RoomFeed, 'follow'>;
  /** The feed key whose pings re-read the record; the room's id unless given. */
  feedKey?: string;
  /** A record the host already holds (read before it navigated here): the first render draws it. */
  initial?: R;
  /** Whether this read joins a room that does not name the viewer yet; every room unless given. */
  shouldJoin?: (room: R) => boolean;
  /** Each record the read lands, before it is drawn. */
  onRead?: (room: R) => void;
  /** The room is not there any more: its leader closed it. */
  onGone?: () => void;
}

export interface RoomJoin<R extends RoomViewBase> {
  /** The room record, or null until one has landed. */
  view: R | null;
  /** The record has answered, success or failure. */
  resolved: boolean;
  /** The room answered with a refusal rather than a record: nothing more to wait for. */
  settled: boolean;
  locked: RoomLock | null;
  /** A join refused in the server's own words. */
  joinError: string | null;
  /** The password field's text. */
  password: string;
  setPassword: (value: string) => void;
  /** Join again with the field's password: the gate comes down and the next attempt starts. */
  submitPassword: () => void;
  /**
   * A join the host sent on its own route was refused: a lock raises the gate and answers null,
   * anything else answers the server's sentence for the host to show.
   */
  refuse: (join: RoomJoinRefused) => string | null;
  /** The current attempt; a host's own join re-runs when it changes. */
  attempt: number;
  /** The password the current attempt joins with, `''` for none. */
  sentPassword: string;
  /** One of the host's own writes answered with the room: it is drawn, and a read sent before it is sent again. */
  wrote: (room: R) => void;
}

export function useRoomJoin<R extends RoomViewBase>(roomId: string, options: RoomJoinOptions<R>): RoomJoin<R> {
  const { core, feed, feedKey = roomId, initial } = options;
  const [view, setView] = useState<R | null>(initial ?? null);
  const [resolved, setResolved] = useState(initial !== undefined);
  const [locked, setLocked] = useState<RoomLock | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [attempt, setAttempt] = useState({ count: 0, password: '' });
  // The latest callbacks, read when a read lands: the host's fresh closures every render never re-follow the feed.
  const callbacks = useRef(options);
  callbacks.current = options;
  const sent = useRef({ reads: 0, writes: 0 });

  useEffect(() => {
    let live = true;
    let joined = false;
    let stop = false;
    const read = (): void => {
      if (stop) return;
      const mine = (sent.current.reads += 1);
      const writesBefore = sent.current.writes;
      const verdict = (): 'keep' | 'drop' | 'reread' => (mine !== sent.current.reads ? 'drop' : writesBefore !== sent.current.writes ? 'reread' : 'keep');
      void core.get(roomId).then(
        (room) => {
          if (!live) return;
          const landed = verdict();
          if (landed === 'drop') return;
          if (room === null) {
            setResolved(true);
            callbacks.current.onGone?.();
            return;
          }
          if (landed === 'reread') {
            read();
            return;
          }
          callbacks.current.onRead?.(room);
          setView(room);
          setResolved(true);
          setJoinError(null);
          if (joined || room.members.some((m) => m.id === room.you.id) || callbacks.current.shouldJoin?.(room) === false) return;
          joined = true;
          void core.join(roomId, attempt.password === '' ? undefined : attempt.password).then(
            (join) => {
              if (!live) return;
              if (join.ok) {
                read();
                return;
              }
              stop = true;
              const refused = joinRefusal(join, attempt.password);
              if ('locked' in refused) setLocked(refused.locked);
              else setJoinError(refused.message);
            },
            (err: unknown) => {
              if (!live) return;
              stop = true;
              setJoinError(messageOf(err));
            },
          );
        },
        () => {
          // The record could not be read. The host's other reads say why in words; what this must
          // not do is keep the body hidden as well, so the gate opens.
          if (live && verdict() !== 'drop') setResolved(true);
        },
      );
    };
    const stopFollowing = feed.follow({ room: feedKey }, read);
    return () => {
      live = false;
      stopFollowing();
    };
  }, [core, feed, roomId, feedKey, attempt]);

  const submitPassword = useCallback(() => {
    setLocked(null);
    setJoinError(null);
    setAttempt((last) => ({ count: last.count + 1, password }));
  }, [password]);
  const sentPassword = attempt.password;
  const refuse = useCallback(
    (join: RoomJoinRefused): string | null => {
      const refused = joinRefusal(join, sentPassword);
      if ('message' in refused) return refused.message;
      setLocked(refused.locked);
      return null;
    },
    [sentPassword],
  );
  const wrote = useCallback((room: R) => {
    sent.current.writes += 1;
    setView(room);
  }, []);

  return {
    view,
    resolved,
    settled: locked !== null || joinError !== null,
    locked,
    joinError,
    password,
    setPassword,
    submitPassword,
    refuse,
    attempt: attempt.count,
    sentPassword,
    wrote,
  };
}
