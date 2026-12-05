/*
 * A Gauntlet room's own state: the eras it is offered in, its board as I may see it, and my moves on
 * it.
 *
 * The board is read on the room's own feed: every move the server stores pings it, so both screens
 * and every watcher follow the board, latest-wins (`latestReads`). A tournament scopes the read to MY
 * OWN table (`gauntletTableId`); between rounds, before I have one, there is nothing of mine to show,
 * and in any other mode the board is null.
 */
import { useEffect, useRef, useState } from 'react';

import type { ConstructedMode, GauntletView } from '@hadoku/shared';
import type { RoomFeed } from '@hadoku/game-ui/rooms/feed.ts';
import { latestReads } from '@hadoku/game-ui/rooms/latest.ts';
import { messageOf } from '@hadoku/game-ui/load.ts';

import type { GauntletEraOption, GauntletOutcome, TablesClient } from '../tables.ts';

export interface GauntletRoomInput {
  client: TablesClient;
  feed: RoomFeed;
  roomId: string;
  mode: ConstructedMode | null;
  tournament: boolean;
  /** My own table in a tournament; `undefined` reads the room's first table. */
  gauntletTableId: string | undefined;
  setActionError: (message: string | null) => void;
}

export function useGauntletRoom({ client, feed, roomId, mode, tournament, gauntletTableId, setActionError }: GauntletRoomInput) {
  const [gauntlet, setGauntlet] = useState<GauntletView | null>(null);
  /** The Gauntlet's reads and this screen's own moves, latest-wins. */
  const [gauntletReads] = useState(latestReads);
  /** The eras a Gauntlet is offered in, read once the room is on Gauntlet. */
  const [gauntletEras, setGauntletEras] = useState<GauntletEraOption[] | null>(null);
  const wantsGauntletEras = mode === 'gauntlet' && gauntletEras === null;
  useEffect(() => {
    if (!wantsGauntletEras) return;
    let live = true;
    client
      .gauntletEras()
      .then((eras) => {
        if (live) setGauntletEras(eras);
      })
      .catch((err: unknown) => {
        if (live) setActionError(messageOf(err));
      });
    return () => {
      live = false;
    };
  }, [client, wantsGauntletEras]);

  useEffect(() => {
    if (mode !== 'gauntlet' || (tournament && gauntletTableId === undefined)) {
      setGauntlet(null);
      return;
    }
    let live = true;
    const read = (): void => {
      const landed = gauntletReads.read();
      client.gauntlet(roomId, gauntletTableId).then(
        (next) => {
          if (!live) return;
          const verdict = landed();
          if (verdict === 'keep') setGauntlet(next);
          else if (verdict === 'reread') read();
        },
        (err: unknown) => {
          if (live && landed() !== 'drop') setActionError(messageOf(err));
        },
      );
    };
    const stopFollowing = feed.follow({ room: roomId }, read);
    return () => {
      live = false;
      stopFollowing();
    };
  }, [client, feed, roomId, mode, gauntletReads, tournament, gauntletTableId]);

  /**
   * One Gauntlet move (ready, ban, pick, choose): the board as it now stands, or the server's words.
   * One at a time: a press while a move is unanswered was made on the board that answer replaces, so
   * it is dropped, not sent: a double click on a ban would otherwise send it twice, and the second
   * would come back "it is not your turn" as the room's error line.
   */
  const gauntletMoving = useRef(false);
  const gauntletMove = (move: () => Promise<GauntletOutcome>): void => {
    if (gauntletMoving.current) return;
    gauntletMoving.current = true;
    setActionError(null);
    move()
      .then((outcome) => {
        if (!outcome.ok) {
          setActionError(outcome.error);
          return;
        }
        gauntletReads.wrote();
        setGauntlet(outcome.view);
      })
      .catch((err: unknown) => setActionError(messageOf(err)))
      .finally(() => {
        gauntletMoving.current = false;
      });
  };

  return { gauntlet, gauntletEras, gauntletMove };
}
