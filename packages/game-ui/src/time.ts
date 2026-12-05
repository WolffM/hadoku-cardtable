/*
 * A duration as `m:ss`. A countdown rounds up, so it reads 0:00 only once its time is gone; time spent
 * rounds down, as a stopwatch does, so 59.6 seconds is still 0:59.
 */
export function mmss(ms: number, round: 'up' | 'down'): string {
  const seconds = Math.max(0, ms) / 1000;
  const s = round === 'up' ? Math.ceil(seconds) : Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
