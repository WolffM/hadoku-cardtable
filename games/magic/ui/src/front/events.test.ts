// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { EventView } from '@hadoku/shared';

import { countdown } from '@hadoku/game-ui/front/countdown.ts';
import { eventsClient, fromLocalInput, refreshEvents, setEventsClient, toLocalInput, upcoming, useEvents } from './events.ts';

const at = (iso: string, title = iso): EventView => ({ id: title, kind: 'room', title, startsAt: iso, organizer: 'alice', mine: false, joined: false, roomId: null, room: null, signups: [] });

describe('upcoming', () => {
  it('is every event, soonest first, whatever order they came in: the calendar scrolls, it never cuts', () => {
    const events = [at('2026-11-04T20:00:00Z'), at('2026-11-01T20:00:00Z'), at('2026-11-03T20:00:00Z'), at('2026-11-02T20:00:00Z')];
    expect(upcoming(events).map((e) => e.startsAt)).toEqual(['2026-11-01T20:00:00Z', '2026-11-02T20:00:00Z', '2026-11-03T20:00:00Z', '2026-11-04T20:00:00Z']);
    expect(upcoming([])).toEqual([]);
  });
});

describe('refreshEvents', () => {
  afterEach(() => {
    cleanup();
    setEventsClient(eventsClient());
  });

  it('ends every reader on the newer list when an older read answers after it', async () => {
    const reads: ((events: EventView[]) => void)[] = [];
    const list = () =>
      new Promise<EventView[]>((resolve) => {
        reads.push(resolve);
      });
    setEventsClient({ ...eventsClient(), list });
    const readers = [renderHook(() => useEvents()), renderHook(() => useEvents())];
    await act(async () => {
      for (const answer of reads.splice(0)) answer([]);
    });

    void refreshEvents();
    void refreshEvents();
    const [older, newer] = reads;
    await act(async () => newer!([at('2026-11-02T20:00:00Z', 'newer')]));
    await act(async () => older!([at('2026-11-01T20:00:00Z', 'older')]));

    for (const reader of readers) expect(reader.result.current.events?.map((e) => e.id)).toEqual(['newer']);
  });
});

describe('countdown', () => {
  const now = Date.parse('2026-10-28T12:00:00Z');
  it('reads days and hours, hours and minutes, or minutes, rounding a part-minute up', () => {
    expect(countdown('2026-10-30T16:00:00Z', now)).toBe('in 2d 4h');
    expect(countdown('2026-10-30T12:00:00Z', now)).toBe('in 2d');
    expect(countdown('2026-10-28T15:10:00Z', now)).toBe('in 3h 10m');
    expect(countdown('2026-10-28T15:00:00Z', now)).toBe('in 3h');
    expect(countdown('2026-10-28T12:24:30Z', now)).toBe('in 25m');
  });
  it('is "now" once it has started', () => {
    expect(countdown('2026-10-28T12:00:00Z', now)).toBe('now');
    expect(countdown('2026-10-28T09:00:00Z', now)).toBe('now');
  });
});

describe('the datetime-local round trip', () => {
  it('reads back the instant it wrote, in the viewer’s own zone', () => {
    const iso = '2026-11-01T20:30:00.000Z';
    expect(fromLocalInput(toLocalInput(iso))).toBe(iso);
  });
  it('is null for an empty or unreadable value', () => {
    expect(fromLocalInput('')).toBeNull();
    expect(fromLocalInput('not a date')).toBeNull();
  });
});
