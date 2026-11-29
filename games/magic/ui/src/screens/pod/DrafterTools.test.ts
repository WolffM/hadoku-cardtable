// @vitest-environment jsdom
/*
 * The leader's menu on the drafters: what it offers for whom, that each act is confirmed once before
 * anything is sent, and that a refusal is shown where it was pressed rather than swallowed. Its own
 * behaviour against the real server is `e2e/pod-leaver-tools.spec.ts`; whether the bar carries one at
 * all is `PodScreen`'s (`ctx.leader`, the drafting phase, a pod with drafters), proved there.
 *
 * The acts are keyed on the DRAFTER, never on their seat: a drafter whose page has closed has no
 * occupant and a held seat carries no identity, which is exactly when a leader needs them
 * (`DrafterTools.tsx`'s own header). So these cases name an absent drafter among the present ones.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { DrafterTools } from './DrafterTools.tsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const ROOM = 'r-pod';
const NAMES: Record<string, string> = { 'u-bob': 'Bob', 'u-gone': 'Gone', 'u-out': 'Out' };
const nameOf = (id: string): string => NAMES[id] ?? id;

/** The menu over `drafters`, with `fetch` answering every call `answer`. */
function open(answer: () => Promise<Response>, drafters: string[] = ['u-bob', 'u-gone'], dropped: string[] = []): void {
  vi.stubGlobal('fetch', vi.fn(answer));
  render(createElement(DrafterTools, { roomId: ROOM, drafters, nameOf, dropped }));
}

const ok = (): Promise<Response> => Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }));
const refused = (error: string): (() => Promise<Response>) => () =>
  Promise.resolve(new Response(JSON.stringify({ error }), { status: 409, headers: { 'content-type': 'application/json' } }));

const press = async (testId: string): Promise<void> => {
  await act(async () => {
    fireEvent.click(screen.getByTestId(testId));
  });
};

const calls = (): [string, RequestInit | undefined][] => (globalThis.fetch as unknown as { mock: { calls: [string, RequestInit | undefined][] } }).mock.calls;
const bodyOf = (n: number): unknown => JSON.parse(String(calls()[n]![1]?.body));

describe('the leader’s menu on the drafters', () => {
  it('offers every drafter by name — the one whose page has closed as much as the one still picking', async () => {
    open(ok);
    await press('drafters-more');
    // Each drafter's acts under their own name, so a pod of nine reads as nine groups, not 27 lines.
    expect(screen.getAllByTestId('drafters-group').map((el) => el.textContent)).toEqual(['Bob', 'Gone']);
    expect(screen.getByTestId('drafters-u-bob-pick-for-on').textContent).toBe('Let the bot pick');
    expect(screen.getByTestId('drafters-u-bob-pick-for-off').textContent).toBe('Hand the seat back');
    expect(screen.getByTestId('drafters-u-bob-dq').textContent).toBe('DQ');
    expect(screen.getByTestId('drafters-u-gone-pick-for-on')).toBeTruthy();
    expect(screen.getByTestId('drafters-u-gone-dq')).toBeTruthy();
  });

  it('offers no DQ for a drafter already out of the event, and still offers their seat', async () => {
    open(ok, ['u-bob', 'u-out'], ['u-out']);
    await press('drafters-more');
    expect(screen.queryByTestId('drafters-u-out-dq'), 'nothing left to DQ them from').toBeNull();
    expect(screen.getByTestId('drafters-u-out-pick-for-on')).toBeTruthy();
    expect(screen.getByTestId('drafters-u-bob-dq')).toBeTruthy();
  });

  it('draws nothing at all when nobody is drafting', () => {
    open(ok, []);
    expect(screen.queryByTestId('drafters-more')).toBeNull();
  });

  it('sends nothing until the act is confirmed, and cancelling sends nothing at all', async () => {
    open(ok);
    await press('drafters-more');
    await press('drafters-u-bob-dq');
    expect(screen.getByTestId('drafters-u-bob-dq-confirm')).toBeTruthy();
    expect(screen.getByTestId('drafters-u-bob-dq-yes').textContent, 'the confirm says who it is about').toBe('DQ Bob');
    expect(calls(), 'nothing is sent by opening a confirm').toHaveLength(0);
    await press('drafters-u-bob-dq-keep');
    expect(calls()).toHaveLength(0);
    expect(screen.queryByTestId('drafters-u-bob-dq-confirm')).toBeNull();
  });

  it('a confirmed act posts to its own route, for the drafter it names, and closes', async () => {
    open(ok);
    for (const [key, route, body] of [
      ['u-bob-pick-for-on', `rooms/${ROOM}/draft/pick-for`, { memberId: 'u-bob', on: true }],
      ['u-gone-pick-for-on', `rooms/${ROOM}/draft/pick-for`, { memberId: 'u-gone', on: true }],
      ['u-gone-pick-for-off', `rooms/${ROOM}/draft/pick-for`, { memberId: 'u-gone', on: false }],
      ['u-bob-dq', `rooms/${ROOM}/pod/dq`, { memberId: 'u-bob' }],
    ] as const) {
      const before = calls().length;
      await press('drafters-more');
      await press(`drafters-${key}`);
      await press(`drafters-${key}-yes`);
      expect(calls()).toHaveLength(before + 1);
      expect(String(calls()[before]![0]), `${key} posts to its own route`).toContain(route);
      expect(bodyOf(before), `${key} names its own drafter`).toEqual(body);
      expect(screen.queryByTestId('drafters-tools'), `${key} closes once the server has it`).toBeNull();
    }
  });

  it('a refusal is shown in the modal it was pressed from, never swallowed', async () => {
    open(refused('already dropped'));
    await press('drafters-more');
    await press('drafters-u-bob-dq');
    await press('drafters-u-bob-dq-yes');
    expect(screen.getByRole('alert').textContent).toContain('already dropped');
  });
});
