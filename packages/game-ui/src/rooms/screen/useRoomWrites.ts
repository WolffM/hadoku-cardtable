/*
 * A room screen's writes, one at a time, held here and never drawn: greying every control for the
 * round trip makes the room blink on each press. A press while a write is in flight waits its turn and
 * goes out once that write has answered, in the order the presses were made.
 */
import { useRef } from 'react';

export interface RoomWrites {
  /**
   * Send `write` now, or once the write in flight has answered. `settled` runs once `write` has
   * answered, after the next queued write has gone out.
   */
  send(write: () => Promise<unknown>, settled?: () => void): void;
}

export function useRoomWrites(): RoomWrites {
  const queue = useRef<{ busy: boolean; later: (() => void)[] }>({ busy: false, later: [] });
  const send = (write: () => Promise<unknown>, settled?: () => void): void => {
    const q = queue.current;
    if (q.busy) {
      q.later.push(() => send(write, settled));
      return;
    }
    q.busy = true;
    void write().finally(() => {
      q.busy = false;
      while (!q.busy && q.later.length > 0) q.later.shift()!();
      settled?.();
    });
  };
  return { send };
}
