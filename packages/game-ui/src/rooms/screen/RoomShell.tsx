/*
 * The room screen's own chrome: the shell, the title, the header's tool row, the streamed/builtin
 * split, the password gate, and the one message a room that could not be read gets. Every room
 * has this, whatever it plays — a game type's own content is a slot (`children`), never something
 * this file knows the shape of.
 *
 * Nothing here is Magic's: no deck, no mode, no table. What a game type puts in the header
 * (Magic's own settings panel, say) arrives already built, as `headerTools`; what it puts in the
 * room's body arrives as `children`, rendered only once `resolved` is true and the room is not
 * streamed — a streamed room draws `streamedBody` instead, and neither draws until the room record
 * has answered.
 *
 * Only the member count, the title, `resolved` and the body are always given. Every other prop is
 * off when absent: no tools, no streamed mode, no loading body, no password gate, no missing-room
 * message. A game with none of those passes nothing for them.
 *
 * While the game in the body says a match is live (`live`), the head row is not drawn at all —
 * no title, no Leave, no tools — so the game has the room to itself, and its own menu offers the
 * way out (`GameSetupProps.leave`). It comes back the moment `live` is false again. The room's
 * leave stays registered throughout, so the page's top bar still leaves through it.
 */
import { useState, type ReactNode, type RefCallback } from 'react';

import { leaveRoomThen, useRoomHome, useRoomLeave, type LeaveRoom } from './room-exit.tsx';
import '../../components/Button.css';
import './RoomShell.css';

export interface RoomShellProps {
  shellRef?: RefCallback<HTMLElement>;
  /** `view.members.length` once the room record has one; the room screen's own `data-members`. */
  dataMembers: number | undefined;
  /** The room's own name, once either read has it. */
  roomTitle: string | undefined;
  /** What the game type draws beside the title (a scheduled room's sign-ups); absent, nothing. */
  titleAside?: ReactNode;
  /** The room answered with a refusal rather than useful data: nothing more to wait for, so the
   * title falls back to "Room" instead of staying a skeleton. */
  settled?: boolean;
  /**
   * The game's `/leave` for this room. Given, and the host has a way home (`RoomHomeProvider`), the
   * head row draws Leave, and the page's top bar leaves through it too (`room-exit.tsx`).
   */
  leave?: LeaveRoom;
  /**
   * Leaving now costs the viewer their place in an event (a tournament under way), and this is what the
   * leave is called: Leave reads so, asks once more before it leaves, and the top bar only goes home.
   */
  leaveAsks?: string;
  /** Close, Settings, and whatever the game type's own settings panel wants beside them. */
  headerTools?: ReactNode;
  streamed?: boolean;
  /** A streamed room says so under its name; absent for a builtin one. */
  streamedSubLine?: ReactNode;
  /** The room record has answered, success or failure. */
  resolved: boolean;
  /** Neither read has answered enough to draw anything real yet. */
  pending?: boolean;
  /** What a loading room draws while `pending`. */
  pendingBody?: ReactNode;
  /** A streamed room's own body — one container per seat, each a stream. */
  streamedBody?: ReactNode;
  locked?: 'need' | 'wrong' | 'rate-limited' | null;
  password?: string;
  onPasswordChange?: (value: string) => void;
  onPasswordSubmit?: () => void;
  /** The table could not be read at all, and no password prompt is standing between here and it. */
  roomMissingMessage?: string | null;
  /** The game in the body is playing a match (`GameSetupProps.onLive`): the head row steps aside until it is not. */
  live?: boolean;
  /** The game type's own content: its setup, its game, in that order. */
  children: ReactNode;
}

export function RoomShell({
  shellRef,
  dataMembers,
  roomTitle,
  titleAside,
  settled = false,
  leave,
  leaveAsks,
  headerTools = null,
  streamed = false,
  streamedSubLine = null,
  resolved,
  pending = false,
  pendingBody = null,
  streamedBody = null,
  locked = null,
  password = '',
  onPasswordChange,
  onPasswordSubmit,
  roomMissingMessage = null,
  live = false,
  children,
}: RoomShellProps) {
  useRoomLeave(leaveAsks === undefined ? (leave ?? null) : null);
  const home = useRoomHome();
  return (
    <div ref={shellRef} className="shell shell--fit" data-testid="constructed" data-members={dataMembers} data-live={live ? 'true' : undefined}>
      {!live && (
        <header className="shell__head">
          {/* The room's own name, never its id: until the room has answered, a
              skeleton line where the name will be. */}
          {roomTitle !== undefined ? (
            <h1 className="shell__title" data-testid="room-name">
              {roomTitle}
            </h1>
          ) : settled ? (
            <h1 className="shell__title">Room</h1>
          ) : (
            <span className="skeleton skeleton--title" />
          )}
          {roomTitle !== undefined && titleAside}
          <div className="shell__tools">
            {leave !== undefined && home !== null && <RoomLeave leave={leave} asks={leaveAsks} home={home} />}
            {headerTools}
          </div>
          {resolved && streamed && streamedSubLine}
        </header>
      )}

      <main className="lobby lobby--room" aria-busy={pending ? 'true' : undefined}>
        {pending && pendingBody}
        {streamed && streamedBody}
        {/* Everything below is the builtin room. It waits for the room record as well as the
            table so a streamed room never flashes a deck picker on its way in; both reads are in
            flight together, so this is not a second round trip. */}
        {!streamed && resolved && (
          <>
            {locked !== null && (
              <form
                className="lobby__locked ct-panel"
                data-testid="room-locked"
                onSubmit={(e) => {
                  e.preventDefault();
                  onPasswordSubmit?.();
                }}
              >
                <p role="alert">
                  {locked === 'need' ? 'This room needs a password.' : locked === 'wrong' ? 'Wrong password.' : 'Too many attempts.'}
                </p>
                <label htmlFor="room-password">Password</label>
                <input
                  id="room-password"
                  data-testid="room-password"
                  type="password"
                  autoComplete="off"
                  value={password}
                  onChange={(e) => onPasswordChange?.(e.target.value)}
                />
                <button type="submit" data-testid="room-password-submit" disabled={locked === 'rate-limited'}>
                  Join
                </button>
              </form>
            )}
            {locked === null && roomMissingMessage !== null && (
              <p className="ct-error" role="alert" data-testid="room-missing">
                {roomMissingMessage}
              </p>
            )}
            {children}
          </>
        )}
      </main>
    </div>
  );
}

/** The head row's Leave. A leave that costs an event (`asks`) is asked once more, by its name, before it leaves. */
function RoomLeave({ leave, asks, home }: { leave: LeaveRoom; asks: string | undefined; home: () => void }) {
  const [leaving, setLeaving] = useState(false);
  const [asking, setAsking] = useState(false);
  if (asks === undefined || !asking) {
    return (
      <button
        type="button"
        className="room-leave ct-action"
        data-testid="room-leave"
        disabled={leaving}
        onClick={() => {
          if (asks !== undefined) {
            setAsking(true);
            return;
          }
          setLeaving(true);
          void leaveRoomThen(home);
        }}
      >
        <span className="ct-action__label">{asks ?? 'Leave'}</span>
      </button>
    );
  }
  return (
    <span className="room-leave__ask" data-testid="room-leave-ask">
      <button type="button" className="room-leave ct-action" data-testid="room-leave-no" autoFocus disabled={leaving} onClick={() => setAsking(false)}>
        <span className="ct-action__label">Cancel</span>
      </button>
      <button
        type="button"
        className="room-leave ct-action ct-action--danger"
        data-testid="room-leave-yes"
        disabled={leaving}
        onClick={() => {
          setLeaving(true);
          void leave().finally(home);
        }}
      >
        <span className="ct-action__label">{asks}</span>
      </button>
    </span>
  );
}
