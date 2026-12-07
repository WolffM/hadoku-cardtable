/*
 * BundleSlot — mounts a same-origin game bundle (a module exporting `GameBundleModule`) inside
 * the room screen, the way watchparty mounts one inside its own room: through
 * `@wolffm/rooms-client/react`'s `useGameBundle` (over its `mountGameBundle`), never by importing the bundle's own code here. A
 * game type registers it as its `GameRoomUi.game` (`./external-games.tsx`, one of cardtable's
 * configured external games, today bomberman); this file knows nothing about bomberman or any
 * other bundle, only the contract.
 *
 * `platform`: imports nothing of Magic's. `view` comes in as `RoomViewBase`
 * (`./game-setup.ts`), never `@hadoku/shared`'s `RoomBody` — that package is Magic's to import,
 * this one is not.
 *
 * ## Where `match.seats` comes from
 *
 * The room's own seats, `view.seats` (`RoomView.seats`): every joiner is sat while a seat is open
 * (the 2026-11-02 ruling, `seats-and-watchers-contract`), and everyone else watches. The relay
 * seats each socket by the same list (`Lobby.gameSeatOf`), so the seat a bundle is told is the
 * seat its channel speaks for. `match.seats` names each held seat by its own number (an open
 * seat is left out, so a pod's eight places do not read as eight players); `match.seat` is the
 * caller's own seat (by `me.userId`, which is `view.you.id`), or null for a watcher.
 *
 * ## When it mounts
 *
 * As soon as `view` and the viewer's identity have both resolved — there is no server-side
 * "start" for a pod game type outside Magic's own draft deal, and the lobby's start route refuses
 * one (`games/magic/server/src/room/lobby.ts`, nobody's this wave), so gating on `underway` would simply
 * never show the game. `view === null`, or identity not yet settled, both render an empty slot
 * rather than mount with a guess.
 *
 * ## `ctx.channel`
 *
 * A slot told `relay` (its game type's `runtime: 'relay'`, which the registering code knows) gets a
 * `MatchChannel` built from a relay socket (`./relay-channel.ts`), the host's own transport for a
 * game with no server of its own — never both a channel AND the game's own server (bomberman is
 * one). The channel is opened once per room (`view.id`), not rebuilt on every `ctx` change, and
 * disposed the moment this slot stops needing it — a different room, `relay` turned off, or an
 * unmount. It is told the viewer's seat, so a join answered before the room seated them is sent
 * again. While its connection drops, restarts or rejoins, the slot draws the same connection
 * banner a draft does over the game; a game with its own server says its own.
 *
 * When a newer tab of this player takes the seat (`elsewhere`), the slot covers the game with the
 * session's own taken question, whose Play here takes it back, and no connection banner: the drop is
 * on purpose. In the full app the session's prompt has already replaced the screen.
 *
 * ## The result
 *
 * When the relay match ends on the leader's `{ t: 'over', winners }`, the host says so to every
 * screen (`relay:ended`), and this slot shows the winners under the game: the room's result,
 * not the bundle's. `winners` are seat numbers in `match.seats`' numbering above — the one the
 * bundle itself was handed — so they name the same people on every screen. A screen that loads
 * the room after the end shows it too (the join answers with it), and it stays until the next
 * match is under way.
 *
 * ## The next match
 *
 * A relay room plays one match after another. On the end, the channel has already joined the
 * room's next match (`./relay-channel.ts`), and this slot mounts the bundle afresh on the same
 * channel: a bundle treats `over` as final for the match it was mounted for, so the next match
 * is a fresh mount, exactly as on first entering the room.
 *
 * ## Live, and the way out
 *
 * A bundle may say a match is being played in it (`ctx.setLive(true)`) and that it no longer is
 * (`false`). This slot passes that up as `onLive`, so the room screen can step its own head row
 * (the title, Leave, the leader's Reset and Close) out of the way while a match is live, the way
 * a dealt draft pod draws with no room chrome at all. A slot that unmounts says `false` on its
 * way out, and a bundle mounted afresh starts from not live, so the chrome is never left hidden
 * by a game that is gone. While the head row is hidden its Leave is the bundle's to offer:
 * `ctx.close()` calls `onClose`, which the room screen makes the room's own leave.
 *
 * ## `ctx.prefs`
 *
 * The player's motion switches, mute and volume (0–1), at mount and through `update()` on every
 * change, so a bundle honours what the site's own pages do (`docs/GAME_AUTHORS.md`).
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useGameBundle } from '@wolffm/rooms-client/react';
import type { GameBundleContext, MatchInfo, SeatInfo } from '@wolffm/rooms-protocol';
import { useHadokuTheme } from '@wolffm/themes';
import { motionState, subscribeMotion, type MotionState } from '@hadoku/ui-shell/motion';
import { getLevel, isMuted, subscribeSound } from '@hadoku/ui-shell/sound';

import { ConnectionBanner } from '../components/ConnectionBanner.tsx';
import { connectionState, isWorthShowing, type ConnectionState } from '../components/connection-state.ts';
import { SessionPrompt } from '../room/SessionPrompt.tsx';
import { useWhoami } from '../room/whoami.ts';
import type { RoomViewBase } from './game-setup.ts';
import { openRelayChannel, type RelayChannel } from './relay-channel.ts';
import './BundleSlot.css';

export interface BundleSlotProps {
  /** The bundle's module URL: a same-origin path, e.g. `/bomberman/embed/bomberman-embed.js`. */
  src: string;
  view: RoomViewBase | null;
  me: { userId: string; isLeader: boolean };
  /** The game plays over the host's relay, so the bundle gets `ctx.channel` (see "`ctx.channel`" above). */
  relay?: boolean;
  /**
   * Called when the bundle asks to close. There is no default — whether "close" means leaving
   * the room, or something lighter, is the caller's to decide; omitted, close is a no-op.
   */
  onClose?: () => void;
  /**
   * The bundle says a match is (`true`) or is no longer (`false`) being played in it
   * (`ctx.setLive`); called with `false` when the bundle unmounts or is mounted afresh. Omitted,
   * the bundle's `setLive` is a no-op.
   */
  onLive?: (live: boolean) => void;
}

/** The player's switches (see "`ctx.prefs`" above) as one string, so a switch set again to what it was is no change. */
const prefsNow = (): string => JSON.stringify({ motion: motionState(), muted: isMuted(), level: getLevel('volume') });
function subscribePrefs(fn: () => void): () => void {
  const offs = [subscribeMotion(fn), subscribeSound(fn)];
  return () => offs.forEach((off) => off());
}

/**
 * `GameBundleContext` widened with `setLive` and `prefs`, which `@wolffm/rooms-protocol`'s
 * `GameBundleContext` does not carry. A LOCAL structural type, so this file compiles against any
 * version of it; a field the protocol comes to carry leaves this alias with nothing to add.
 */
type HostedBundleContext = GameBundleContext & { setLive?(live: boolean): void; prefs: { motion: MotionState; muted: boolean; level: number } };

/** The member holding seat `seat`, or null for an open seat. */
function seatHolder(view: RoomViewBase, seat: number): RoomViewBase['members'][number] | null {
  const holder = view.seats[seat];
  return view.members.find((m) => m.id === holder) ?? null;
}

/** The name of the member holding seat `seat`, or null for an open seat. */
function seatHolderName(view: RoomViewBase, seat: number): string | null {
  return seatHolder(view, seat)?.name ?? null;
}

/**
 * `SeatInfo` widened with `sprite` — `@wolffm/rooms-protocol` is pinned to 0.45.99 here as of
 * this wave (`docs/planning/s3-2026-11-17.md` §G.3's last bullet), which has no such field; this
 * is a LOCAL structural type so this file compiles against either version, never a reason to
 * bump the pin or touch a lockfile from this file. Once the pin moves to 0.45.100 (published
 * carrying `SeatInfo.sprite?: string | null`), `SeatInfo` itself carries the field and this alias
 * is exactly `SeatInfo` — delete it then, with no other code change here.
 */
type SeatInfoWithSprite = SeatInfo & { sprite?: string | null };

function matchOf(view: RoomViewBase, myId: string): MatchInfo {
  const seats: SeatInfoWithSprite[] = view.seats.flatMap((_, seat) => {
    const holder = seatHolder(view, seat);
    if (holder === null) return [];
    // Spread, not `sprite: holder.avatarId`: the key is ABSENT for a member with none, the same
    // convention `room/lobby.ts`'s own member record follows — so a room where nobody has picked
    // a character stays byte-identical to before this field existed, and a member who has one
    // now reaches the bundle and the match roster with it, never just the viewer's own (bm1-BR's
    // regression: rooms-protocol's `SeatInfo` had no field to carry it at all).
    // `userId` is the member's id: stable, unique in the room, and never a session id. It was the
    // display name once, so two players called the same thing were one handle to a bundle. The
    // registry userId itself is not in the room view, and a bundle needs only a stable handle.
    return [{ seat, userId: holder.id, name: holder.name, ...(holder.avatarId === undefined ? {} : { sprite: holder.avatarId }) }];
  });
  const seat = view.seats.indexOf(myId);
  return { id: view.id, seat: seat === -1 ? null : seat, seats };
}

export function BundleSlot({ src, view, me, relay = false, onClose, onLive }: BundleSlotProps) {
  const [error, setError] = useState<string | null>(null);
  const { theme } = useHadokuTheme();
  const who = useWhoami();

  const isRelay = relay && view !== null;
  const [channel, setChannel] = useState<RelayChannel | null>(null);
  /** The room's last result (`RelayChannel.onResult`); null while none is shown. */
  const [winners, setWinners] = useState<readonly number[] | null>(null);
  /** How many of this room's relay matches have ended on this screen: each one remounts the bundle. */
  const [matchesEnded, setMatchesEnded] = useState(0);
  const [connection, setConnection] = useState<ConnectionState | null>(null);
  const [elsewhere, setElsewhere] = useState(false);

  // One channel per room, never rebuilt on a theme/identity/seat change — disposed the moment
  // this slot no longer needs one (a different room, or this one turning out not to be relay).
  useEffect(() => {
    if (!isRelay || view === null) return;
    const ch = openRelayChannel(view.id);
    setChannel(ch);
    const offEnded = ch.onEnded(() => setMatchesEnded((n) => n + 1));
    const offResult = ch.onResult(setWinners);
    const offConnection = ch.onConnection((facts) => setConnection(connectionState(facts)));
    const offRole = ch.onRole(() => setElsewhere(true));
    return () => {
      offEnded();
      offResult();
      offConnection();
      offRole();
      ch.close();
      setChannel(null);
      setWinners(null);
      setMatchesEnded(0);
      setConnection(null);
      setElsewhere(false);
    };
  }, [isRelay, view?.id]);

  // A player who opens the room from its link can reach it before the room seats them: the channel
  // joins again, as that seat, once the room does.
  const mySeat = view === null ? null : matchOf(view, me.userId).seat;
  useEffect(() => {
    channel?.seated(mySeat);
  }, [channel, mySeat]);

  // The latest callbacks, read when the bundle calls: a caller's fresh closure every render is
  // never a context change for the bundle. `alive` is false once this slot has unmounted, so a
  // late `setLive(true)` from a bundle on its way out cannot hide the room's chrome for good.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onLiveRef = useRef(onLive);
  onLiveRef.current = onLive;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const prefs = useSyncExternalStore(subscribePrefs, prefsNow);

  const ctx = useMemo<HostedBundleContext | null>(() => {
    if (view === null || who === 'pending' || who === null) return null;
    return {
      roomKey: view.id,
      identity: { userId: who.userId, userType: who.tier, name: who.name },
      theme,
      isLeader: me.isLeader,
      close: () => onCloseRef.current?.(),
      setLive: (live: boolean) => {
        if (alive.current) onLiveRef.current?.(live);
      },
      match: matchOf(view, me.userId),
      prefs: JSON.parse(prefs) as HostedBundleContext['prefs'],
      ...(channel !== null ? { channel } : {}),
    };
  }, [view, who, theme, me.isLeader, me.userId, channel, prefs]);

  const ready = ctx !== null;
  const load = useMemo(() => () => import(/* @vite-ignore */ src), [src]);

  // Mounted once the context first becomes available, and afresh for each relay match after the
  // first (`mountKey`); any other context change goes to the bundle's update(), never a remount
  // (a seat change is not a new game). The platform's hook, watchparty's slot's too.
  const hostRef = useGameBundle({ load, ctx, mountKey: matchesEnded, onError: (message) => setError(message) });
  // A fresh mount starts with no error of the last one's.
  useEffect(() => setError(null), [load, ready, matchesEnded]);
  // Each mount's end — an unmount, or the next match's fresh mount — is the end of anything it
  // said was live (see "Live, and the way out" above).
  useEffect(() => () => onLiveRef.current?.(false), [load, ready, matchesEnded]);

  if (!ready) return <div className="room-bundle-slot" data-testid="room-bundle-slot" />;

  return (
    <div className="room-bundle-slot" data-testid="room-bundle-slot">
      <div ref={hostRef} className="room-bundle-slot__host" />
      {elsewhere && <SessionPrompt state="taken" take={() => { setElsewhere(false); channel?.playHere(); }} />}
      {!elsewhere && connection !== null && isWorthShowing(connection) && (
        <div className="room-bundle-slot__connection">
          <ConnectionBanner state={connection} />
        </div>
      )}
      {winners !== null && winners.length > 0 && view !== null && (
        <p className="room-bundle-slot__result" data-testid="room-bundle-result" data-winners={winners.join(',')}>
          {winners.map((w) => seatHolderName(view, w) ?? `Seat ${w + 1}`).join(', ')} won
        </p>
      )}
      {error !== null && (
        <div role="alert" className="room-bundle-slot__error" data-testid="room-bundle-slot-error">
          {error}
        </div>
      )}
    </div>
  );
}
