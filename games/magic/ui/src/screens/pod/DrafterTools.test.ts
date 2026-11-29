// @vitest-environment jsdom
/*
 * The leader's menu on a drafting seat: what it offers, that each act is confirmed once before anything
 * is sent, and that a refusal is shown where it was pressed rather than swallowed. Its own behaviour
 * against the real server is `e2e/pod-leaver-tools.spec.ts`; whether a seat carries one at all is
 * `PodScreen`'s (`ctx.leader`), proved there.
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
const BOB = 'u-bob';

/** The menu for bob's seat, with `fetch` answering every call `answer`. */
function open(answer: () => Promise<Response>): void {
  vi.stubGlobal('fetch', vi.fn(answer));
  render(createElement(DrafterTools, { roomId: ROOM, memberId: BOB, name: 'Bob' }));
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

describe('the leader’s menu on a drafting seat', () => {
  it('offers the bot its seat, the seat back, and a DQ by name — and sends nothing until the act is confirmed', async () => {
    open(ok);
    await press(`drafter-${BOB}-more`);
    expect(screen.getByTestId(`drafter-${BOB}-pick-for-on`).textContent).toBe('Let the bot pick');
    expect(screen.getByTestId(`drafter-${BOB}-pick-for-off`).textContent).toBe('Hand the seat back');
    expect(screen.getByTestId(`drafter-${BOB}-dq`).textContent).toBe('DQ Bob');
    await press(`drafter-${BOB}-pick-for-on`);
    expect(screen.getByTestId(`drafter-${BOB}-pick-for-on-confirm`)).toBeTruthy();
    expect(calls(), 'nothing is sent by opening a confirm').toHaveLength(0);
  });

  it('cancelling an act sends nothing and leaves the menu', async () => {
    open(ok);
    await press(`drafter-${BOB}-more`);
    await press(`drafter-${BOB}-dq`);
    await press(`drafter-${BOB}-dq-keep`);
    expect(calls()).toHaveLength(0);
    expect(screen.queryByTestId(`drafter-${BOB}-dq-confirm`)).toBeNull();
  });

  it('a confirmed act posts to its own route and closes', async () => {
    open(ok);
    for (const [act_, route, body] of [
      ['pick-for-on', `rooms/${ROOM}/draft/pick-for`, { memberId: BOB, on: true }],
      ['pick-for-off', `rooms/${ROOM}/draft/pick-for`, { memberId: BOB, on: false }],
      ['dq', `rooms/${ROOM}/pod/dq`, { memberId: BOB }],
    ] as const) {
      const before = calls().length;
      await press(`drafter-${BOB}-more`);
      await press(`drafter-${BOB}-${act_}`);
      await press(`drafter-${BOB}-${act_}-yes`);
      expect(calls()).toHaveLength(before + 1);
      expect(String(calls()[before]![0]), `${act_} posts to its own route`).toContain(route);
      expect(bodyOf(before)).toEqual(body);
      expect(screen.queryByTestId(`drafter-${BOB}-tools`), `${act_} closes once the server has it`).toBeNull();
    }
  });

  it('a refusal is shown in the modal it was pressed from, never swallowed', async () => {
    open(refused('already dropped'));
    await press(`drafter-${BOB}-more`);
    await press(`drafter-${BOB}-dq`);
    await press(`drafter-${BOB}-dq-yes`);
    expect(screen.getByRole('alert').textContent).toContain('already dropped');
  });
});
