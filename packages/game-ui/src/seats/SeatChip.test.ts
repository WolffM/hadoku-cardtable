// @vitest-environment jsdom
/*
 * The seat strip's own choices: a game with no Ready step draws no ready pill; a table's own slots
 * take the place of the leader's open-seat actions and of the viewer's own pill, and absent, the
 * strip draws as a pod's.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { cleanup, render, screen } from '@testing-library/react';

import { registerPlayerMark } from '../components/Avatar.tsx';
import { SeatList, type SeatSlot } from './SeatChip.tsx';

afterEach(cleanup);

// The bot's face with no picture: the host's mark, a plain one here.
registerPlayerMark(({ className }) => createElement('span', { className, 'data-testid': 'player-mark' }));

const slots: SeatSlot[] = [
  { seat: 0, occupant: { kind: 'member', id: 'm-1', name: 'Ann', ready: true, leader: true, mine: true } },
  { seat: 1, occupant: { kind: 'member', id: 'm-2', name: 'Bo', ready: false, leader: false, mine: false } },
];
const strip = (readiness?: boolean) => createElement(SeatList, { slots, iLead: false, realSeatCount: 2, mySeat: 0, ...(readiness === undefined ? {} : { readiness }) });

describe('the seat strip', () => {
  it('draws each member’s readiness by default', () => {
    render(strip());
    expect(screen.getByTestId('pod-seat-0-ready').dataset.state).toBe('yes');
    expect(screen.getByTestId('pod-seat-1-ready').dataset.state).toBe('no');
    expect(document.querySelectorAll('[data-ready]')).toHaveLength(2);
  });

  it('draws no ready pill and no ring for a game with no Ready step', () => {
    render(strip(false));
    expect(screen.queryByTestId('pod-seat-0-ready')).toBeNull();
    expect(screen.queryByTestId('pod-seat-1-ready')).toBeNull();
    expect(screen.getByTestId('pod-seat-1').textContent).toContain('Bo');
    // Nor a ring: no avatar says ready or not.
    expect(document.querySelector('[data-ready]')).toBeNull();
  });
});

/** A pod's strip at its fullest: an open seat, a closed one, the bot, my seat and another member's, as its leader. */
const pod: SeatSlot[] = [
  { seat: 0, occupant: { kind: 'member', id: 'm-1', name: 'Ann', ready: false, leader: true, mine: true } },
  { seat: 1, occupant: { kind: 'open' } },
  { seat: 2, occupant: { kind: 'closed' } },
  { seat: 3, occupant: { kind: 'bot', name: 'Bot' } },
  { seat: 4, occupant: { kind: 'member', id: 'm-2', name: 'Bo', ready: true, leader: false, mine: false } },
];
const podStrip = (extra: { openAction?: (seat: number) => ReactNode; mineAction?: ReactNode; className?: string } = {}) =>
  createElement(SeatList, { slots: pod, iLead: true, realSeatCount: 5, mySeat: 0, ...extra });
const within = (seat: number, testId: string) => screen.getByTestId(`pod-seat-${seat}`).querySelector(`[data-testid="${testId}"]`);

describe('the seat strip with no slots given', () => {
  it('draws as a pod’s: the leader’s AI and Close on the open seat, every member’s pill, the strip’s own classes', () => {
    render(podStrip());
    expect(screen.getByTestId('pod-seats').className).toBe('pod-seats edge-cue');
    expect(within(1, 'pod-seat-ai')).not.toBeNull();
    expect(within(1, 'pod-seat-close')).not.toBeNull();
    expect(within(2, 'pod-seat-open')).not.toBeNull();
    expect(within(3, 'pod-seat-ai-remove')).not.toBeNull();
    expect(screen.getByTestId('pod-seat-0-ready').dataset.state).toBe('no');
    expect(screen.getByTestId('pod-seat-4-ready').dataset.state).toBe('yes');
    // Only the open seat says it is open.
    expect([...document.querySelectorAll('[data-seat-open]')].map((li) => li.getAttribute('data-testid'))).toEqual(['pod-seat-1']);
  });
});

describe('the seat strip with a table’s slots', () => {
  it('draws an open seat’s own action in place of the leader’s AI and Close, and nothing where it offers none', () => {
    render(podStrip({ openAction: (seat) => createElement('button', { type: 'button', 'data-testid': 'play-vs-bot', 'data-seat': seat }, 'AI') }));
    expect(within(1, 'play-vs-bot')).not.toBeNull();
    expect(within(1, 'pod-seat-ai')).toBeNull();
    expect(within(1, 'pod-seat-close')).toBeNull();
    cleanup();

    render(podStrip({ openAction: () => null }));
    expect(screen.getByTestId('pod-seat-1').querySelector('.pod-seats__actions')).toBeNull();
    expect(within(1, 'pod-seat-sit')).not.toBeNull();
  });

  it('draws the open seat’s action for a viewer who does not lead the room', () => {
    render(createElement(SeatList, { slots: pod, iLead: false, realSeatCount: 5, mySeat: 0, openAction: () => createElement('button', { type: 'button', 'data-testid': 'play-vs-bot' }, 'AI') }));
    expect(within(1, 'play-vs-bot')).not.toBeNull();
  });

  it('draws my own seat’s control in place of my pill, and leaves everyone else’s pill alone', () => {
    render(podStrip({ mineAction: createElement('button', { type: 'button', 'data-testid': 'ready-toggle' }, 'Ready') }));
    expect(within(0, 'ready-toggle')).not.toBeNull();
    expect(screen.queryByTestId('pod-seat-0-ready')).toBeNull();
    expect(screen.getByTestId('pod-seat-4-ready').dataset.state).toBe('yes');
    expect(within(4, 'ready-toggle')).toBeNull();
  });

  it('adds the caller’s classes to the strip’s own', () => {
    render(podStrip({ className: 'pod-seats--table table-seats' }));
    expect(screen.getByTestId('pod-seats').className).toBe('pod-seats edge-cue pod-seats--table table-seats');
  });
});
