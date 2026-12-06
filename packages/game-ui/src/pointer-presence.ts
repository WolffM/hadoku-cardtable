/*
 * A seat's pointer, shared with the other screens of a game, and the other seats' pointers on this one.
 * The game says what a message is and draws what it hears; this owns when a message goes and when a
 * peer's pointer comes down. A move is sent at most once a period, the latest winning, composed when it
 * goes so it says what the page shows then; a repeat of the last message (by its JSON) is never sent
 * unless said outright; a parked message is said again every restate period while it stands, so a play
 * still being decided reaches the other screen with the pointer at rest; a hidden page says `null`. A
 * peer heard nothing from for the stale time comes down, and so does one the game no longer draws.
 */
import { throttle } from './throttle.ts';

export interface PointerPresenceOptions<P, M> {
  readonly periodMs: number;
  readonly restateMs: number;
  readonly staleMs: number;
  readonly transport: { send(message: M): void };
  /** This seat's message with its pointer at `pointer`, the rest read now; null when it has nothing to say. */
  readonly compose: (pointer: P | null) => M | null;
  /** Whether `message` says something stands parked, to be said again every `restateMs`. */
  readonly parked: (message: M) => boolean;
  /** The peer's pointer comes down: stale or idle. */
  readonly takeDown: () => void;
  /** Where the page says it is hidden: the real `document` by default. */
  readonly doc?: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
}

export function pointerPresence<P, M>(options: PointerPresenceOptions<P, M>) {
  const doc = options.doc ?? document;
  let pointer: P | null = null;
  let last: string | null = null;
  let restate: ReturnType<typeof setTimeout> | null = null;
  let drawn: number | null = null;
  let stale: ReturnType<typeof setTimeout> | null = null;

  /** `message`, out now; a repeat of the last one only when `again`. Whether it went. */
  function emit(message: M, again: boolean): boolean {
    const key = JSON.stringify(message);
    if (key === last && !again) return false;
    last = key;
    moves.sent();
    options.transport.send(message);
    if (restate !== null) clearTimeout(restate);
    restate = !options.parked(message) ? null : setTimeout(restateNow, options.restateMs);
    return true;
  }
  function restateNow(): void {
    restate = null;
    last = null;
    sendAt(pointer);
  }
  const sendAt = (at: P | null): boolean => {
    const message = options.compose(at);
    return message !== null && emit(message, false);
  };
  const moves = throttle(options.periodMs, () => sendAt(pointer), { deferred: true });
  const onVisibility = (): void => {
    if (doc.visibilityState === 'hidden') presence.move(null);
  };
  doc.addEventListener('visibilitychange', onVisibility);

  const presence = {
    /** The pointer is at `at` (null: it left): sent within the period, the latest winning. */
    move(at: P | null): void {
      pointer = at;
      moves.soon();
    },
    /** Sent now, outside the period, composed at the last pointer; still never a repeat. */
    flush: (): void => moves.flush(),
    /** `message` out now, a repeat or not, the move due dropped; `at`, when given, is the last pointer from now on. */
    say(message: M, at?: P): void {
      moves.cancel();
      if (at !== undefined) pointer = at;
      emit(message, true);
    },
    get pointer(): P | null {
      return pointer;
    },
    /** The peer drawn is `seat`'s, heard from now: it comes down after the stale time with no word. */
    receive(seat: number): void {
      drawn = seat;
      if (stale !== null) clearTimeout(stale);
      stale = setTimeout(options.takeDown, options.staleMs);
    },
    /** The seat whose pointer is drawn, or null. */
    get drawn(): number | null {
      return drawn;
    },
    /** The drawn pointer came down: its seat and its stale clock are forgotten. */
    forget(): void {
      drawn = null;
      if (stale !== null) clearTimeout(stale);
      stale = null;
    },
    /** Takes the drawn pointer down when `still(seat)` says that seat is no longer the one drawn. */
    dropIdle(still: (seat: number) => boolean): void {
      if (drawn !== null && !still(drawn)) options.takeDown();
    },
    dispose(): void {
      doc.removeEventListener('visibilitychange', onVisibility);
      moves.cancel();
      if (restate !== null) clearTimeout(restate);
      restate = null;
      presence.forget();
    },
  };
  return presence;
}
