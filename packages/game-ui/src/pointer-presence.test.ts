/*
 * `pointerPresence` (`./pointer-presence.ts`): when a seat's pointer is sent and when a peer's comes
 * down, over a fake transport, a fake page and fake timers. What a message says is the test's own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pointerPresence, type PointerPresenceOptions } from './pointer-presence.ts';

const PERIOD = 50;
const RESTATE = 3_000;
const STALE = 6_000;

type Point = { x: number; y: number };
type Message = { pointer: Point | null; parked: boolean };

/** A seat on a fake page: what it sends, whether its card is parked, and whether its peer's pointer came down. */
function seat() {
  const sent: Message[] = [];
  let visibility: DocumentVisibilityState = 'visible';
  const listeners = new Set<() => void>();
  const state = { parked: false, silent: false, takenDown: 0 };
  const presence = pointerPresence<Point, Message>({
    periodMs: PERIOD,
    restateMs: RESTATE,
    staleMs: STALE,
    transport: { send: (message) => sent.push(message) },
    compose: (pointer) => (state.silent ? null : { pointer, parked: state.parked }),
    parked: (message) => message.parked,
    takeDown: () => {
      state.takenDown += 1;
      presence.forget();
    },
    doc: {
      get visibilityState() {
        return visibility;
      },
      addEventListener: (_: string, l: () => void) => listeners.add(l),
      removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    } as unknown as PointerPresenceOptions<Point, Message>['doc'],
  });
  return {
    presence,
    sent,
    state,
    hide(): void {
      visibility = 'hidden';
      for (const l of listeners) l();
    },
    get listening() {
      return listeners.size;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('sending', () => {
  it('sends at most one message a period, composed when it goes, so the latest position wins', () => {
    const s = seat();
    s.presence.move({ x: 1, y: 1 });
    s.presence.move({ x: 2, y: 2 });
    expect(s.sent, 'composed once the event that asked is through').toEqual([]);
    vi.advanceTimersByTime(0);
    expect(s.sent).toEqual([{ pointer: { x: 2, y: 2 }, parked: false }]);
    s.presence.move({ x: 3, y: 3 });
    s.presence.move({ x: 4, y: 4 });
    vi.advanceTimersByTime(PERIOD - 1);
    expect(s.sent, 'inside the period: held').toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(s.sent).toEqual([
      { pointer: { x: 2, y: 2 }, parked: false },
      { pointer: { x: 4, y: 4 }, parked: false },
    ]);
    expect(s.presence.pointer).toEqual({ x: 4, y: 4 });
  });

  it('never sends a repeat of the last message, by its JSON, unless it is said outright', () => {
    const s = seat();
    s.presence.move({ x: 1, y: 1 });
    vi.advanceTimersByTime(0);
    s.presence.move({ x: 1, y: 1 });
    vi.advanceTimersByTime(PERIOD);
    s.presence.flush();
    expect(s.sent, 'the same message, moved to again and flushed: sent once').toHaveLength(1);
    s.presence.say({ pointer: { x: 1, y: 1 }, parked: false });
    expect(s.sent, 'said outright: sent again').toHaveLength(2);
    s.presence.move({ x: 1, y: 1 });
    vi.advanceTimersByTime(PERIOD);
    expect(s.sent, 'and a move after it is a repeat again').toHaveLength(2);
  });

  it('a message said outright goes now, drops the move due and keeps its pointer as the last one', () => {
    const s = seat();
    s.presence.move({ x: 1, y: 1 });
    s.presence.say({ pointer: { x: 9, y: 9 }, parked: false }, { x: 9, y: 9 });
    vi.advanceTimersByTime(PERIOD * 4);
    expect(s.sent).toEqual([{ pointer: { x: 9, y: 9 }, parked: false }]);
    expect(s.presence.pointer).toEqual({ x: 9, y: 9 });
  });

  it('says a parked message again every restate period while it stands, and stops once it does not', () => {
    const s = seat();
    s.state.parked = true;
    s.presence.move({ x: 5, y: 5 });
    vi.advanceTimersByTime(0);
    expect(s.sent).toHaveLength(1);
    vi.advanceTimersByTime(RESTATE * 3);
    expect(s.sent, 'the pointer at rest: said again on the restate clock, the same message').toHaveLength(4);
    for (const m of s.sent) expect(m).toEqual({ pointer: { x: 5, y: 5 }, parked: true });
    s.state.parked = false;
    s.presence.move({ x: 6, y: 6 });
    vi.advanceTimersByTime(PERIOD);
    const n = s.sent.length;
    expect(s.sent[n - 1], 'no longer parked: said once').toEqual({ pointer: { x: 6, y: 6 }, parked: false });
    vi.advanceTimersByTime(RESTATE * 3);
    expect(s.sent, 'nothing parked, nothing restated').toHaveLength(n);
  });

  it('sends nothing the game has nothing to say about, restate included', () => {
    const s = seat();
    s.state.parked = true;
    s.presence.move({ x: 5, y: 5 });
    vi.advanceTimersByTime(0);
    s.state.silent = true;
    vi.advanceTimersByTime(RESTATE * 2);
    s.presence.move({ x: 6, y: 6 });
    vi.advanceTimersByTime(PERIOD);
    expect(s.sent).toHaveLength(1);
  });

  it('says the pointer has left — `null` — when the page is hidden', () => {
    const s = seat();
    s.presence.move({ x: 1, y: 1 });
    vi.advanceTimersByTime(0);
    s.hide();
    vi.advanceTimersByTime(PERIOD);
    expect(s.sent).toEqual([
      { pointer: { x: 1, y: 1 }, parked: false },
      { pointer: null, parked: false },
    ]);
  });

  it('lets go of the page, its timers and anything due when it is disposed', () => {
    const s = seat();
    s.state.parked = true;
    s.presence.move({ x: 1, y: 1 });
    vi.advanceTimersByTime(0);
    s.presence.move({ x: 2, y: 2 });
    s.presence.receive(1);
    s.presence.dispose();
    vi.advanceTimersByTime(STALE * 2);
    expect(s.sent, 'neither the move due nor a restate').toHaveLength(1);
    expect(s.state.takenDown, 'nor the stale clock').toBe(0);
    expect(s.listening).toBe(0);
  });
});

describe('receiving', () => {
  it('takes a peer’s pointer down once it has heard nothing from it for the stale time, each word starting that clock over', () => {
    const s = seat();
    s.presence.receive(1);
    expect(s.presence.drawn).toBe(1);
    vi.advanceTimersByTime(STALE - 1);
    s.presence.receive(1);
    vi.advanceTimersByTime(STALE - 1);
    expect(s.state.takenDown, 'a word inside the stale time keeps it up').toBe(0);
    vi.advanceTimersByTime(1);
    expect(s.state.takenDown).toBe(1);
    expect(s.presence.drawn).toBeNull();
  });

  it('takes the drawn pointer down when its seat is idle — no longer the one drawn — and leaves it up otherwise', () => {
    const s = seat();
    s.presence.dropIdle(() => false);
    expect(s.state.takenDown, 'nothing drawn: nothing to take down').toBe(0);
    s.presence.receive(1);
    s.presence.dropIdle((seat) => seat === 1);
    expect(s.state.takenDown).toBe(0);
    s.presence.dropIdle((seat) => seat === 0);
    expect(s.state.takenDown).toBe(1);
    vi.advanceTimersByTime(STALE * 2);
    expect(s.state.takenDown, 'the stale clock went with it').toBe(1);
  });
});
