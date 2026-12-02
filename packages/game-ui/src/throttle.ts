/*
 * Paces a send to at most one every `ms`. The caller keeps what is due (the latest point, a merged set) and
 * `fire` sends it; this owns only the timer and when the last send went out. `fire` returns `false` when it
 * sent nothing, so the window does not restart on it.
 */

export interface Throttle {
  /** A send is due: at once when `ms` has passed since the last (only from the timer when `deferred`), else when it has. */
  soon(): void;
  /** The send, now, dropping the one due. */
  flush(): void;
  /** Drops the send due, if any. */
  cancel(): void;
  /** A send went out another way: the next waits `ms` from now. */
  sent(): void;
}

/** `deferred`: what is sent is read once the event that asked is through, so even a send due at once waits for the timer. */
export function throttle(ms: number, fire: () => boolean | void, { deferred = false } = {}): Throttle {
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const flush = (): void => {
    cancel();
    if (fire() !== false) last = Date.now();
  };
  const soon = (): void => {
    if (timer !== null) return;
    const wait = Math.max(0, ms - (Date.now() - last));
    if (wait === 0 && !deferred) flush();
    else timer = setTimeout(flush, wait);
  };
  return { soon, flush, cancel, sent: () => void (last = Date.now()) };
}
