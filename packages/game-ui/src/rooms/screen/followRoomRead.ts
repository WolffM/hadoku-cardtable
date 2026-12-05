/*
 * The one loop a room screen reads its room with: the room's record (`useRoomJoin`) or a game's own
 * read of the room (Magic's table), on the room's feed.
 *
 * The read is sent once when the loop starts following, then on every ping (`../feed.ts`). An answer
 * a newer read overtook is dropped, and one sent before one of the screen's own writes answered is
 * read again (`latestReads`): an older answer never puts older state back.
 *
 * What a kept answer means is the screen's (`land`), and so is whether it asks to join: the record
 * not naming the viewer, a table read refused. The loop joins at most once per follow and reads again
 * when the join goes through. A refused join stops the reads: retrying a locked room on every ping is
 * a rate-limit trip and a password guessing loop nobody asked for. The screen's next attempt (a
 * password submitted) is a new follow.
 */
import { messageOf } from '../../load.ts';
import type { RoomFeed } from '../feed.ts';
import { latestReads, type LatestReads } from '../latest.ts';
import type { RoomJoinOutcome } from '../room-core-client.ts';

/** A join that did not go through. */
export type RoomJoinRefused = Exclude<RoomJoinOutcome<unknown>, { ok: true }>;

export interface RoomRead<T> {
  feed: Pick<RoomFeed, 'follow'>;
  /** The feed key whose pings read again. */
  key: string;
  read: () => Promise<T>;
  /** The latest-wins guard, when the screen's own writes call `wrote()` on it; a fresh one otherwise. */
  reads?: LatestReads;
  /** A kept answer. True asks the loop to join; `joined` says this follow has joined already, and then it does not again. */
  land: (answer: T, joined: boolean) => boolean;
  join: () => Promise<RoomJoinOutcome<unknown>>;
  /** The join was refused (or could not be sent): the reads stop. */
  onRefused: (refused: RoomJoinRefused) => void;
  /** A read that failed and that no newer read overtook. Without it, the failure is the caller's unhandled rejection. */
  failed?: (err: unknown) => void;
}

/** Follow the room and read it; the answer stops following. */
export function followRoomRead<T>({ feed, key, read, reads = latestReads(), land, join, onRefused, failed }: RoomRead<T>): () => void {
  let live = true;
  let joined = false;
  let stop = false;
  const refuse = (refused: RoomJoinRefused): void => {
    stop = true;
    onRefused(refused);
  };
  const next = (): void => {
    if (stop) return;
    const landed = reads.read();
    void read().then(
      (answer) => {
        if (!live) return;
        const verdict = landed();
        if (verdict === 'drop') return;
        if (verdict === 'reread') {
          next();
          return;
        }
        if (!land(answer, joined) || joined) return;
        joined = true;
        void join().then(
          (outcome) => {
            if (!live) return;
            if (outcome.ok) next();
            else refuse(outcome);
          },
          (err: unknown) => {
            if (live) refuse({ ok: false, reason: 'error', message: messageOf(err) });
          },
        );
      },
      failed === undefined
        ? undefined
        : (err: unknown) => {
            if (live && landed() !== 'drop') failed(err);
          },
    );
  };
  const stopFollowing = feed.follow({ room: key }, next);
  return () => {
    live = false;
    stopFollowing();
  };
}
