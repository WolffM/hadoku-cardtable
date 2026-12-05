/*
 * The match transport schemas live once, in `packages/shared/src/match-wire.ts`.
 * The server imports them from there; the UI's `transport.ts` re-exports the
 * shared instances and never a copy of its own. This asserts REFERENCE
 * equality, not deep equality: a second copy parses the same inputs the same
 * way right up until the day someone edits one copy and not the other.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import * as shared from '@hadoku/shared';
import * as uiTransport from './transport.ts';
import { DISCONNECT_GRACE_MS, receivedAt, socketIoMatchTransport } from './transport.ts';

/** The socket `socketIoMatchTransport` opens: what it emitted, with the ack timeout each request carried. */
const socket = vi.hoisted(() => {
  const handlers = new Map<string, ((payload?: unknown) => void)[]>();
  const fake = {
    connected: false,
    sent: [] as { event: string; timeoutMs?: number }[],
    hungUp: false,
    on: (event: string, fn: (payload?: unknown) => void) => void handlers.set(event, [...(handlers.get(event) ?? []), fn]),
    once: (event: string, fn: () => void) => fake.on(event, fn),
    fire: (event: string, payload?: unknown) => (handlers.get(event) ?? []).forEach((fn) => fn(payload)),
    emit: (event: string) => void fake.sent.push({ event }),
    timeout: (timeoutMs: number) => ({ emit: (event: string) => void fake.sent.push({ event, timeoutMs }) }),
    disconnect: () => void (fake.hungUp = true),
  };
  return fake;
});
vi.mock('@hadoku/game-ui/room/socket-options.ts', async (original) => ({ ...(await original<object>()), openSocket: () => socket }));

/** The ten names both `transport.ts` files used to define a second copy of. */
const SHARED_NAMES = [
  'MATCH_EVENTS',
  'MatchRequestSchema',
  'ClientEnvelopeSchema',
  'FullControlSchema',
  'fullControlFrame',
  'AutoYieldSchema',
  'StopPreferenceSchema',
  'TriggerDecisionRequestSchema',
  'TriggerDecisionsSchema',
  'ServerEnvelopeSchema',
  'MatchSnapshotSchema',
  'MatchErrorSchema',
] as const;

describe('the match transport schemas live once', () => {
  it('the UI re-exports the EXACT instance from @hadoku/shared — never a schema of its own', () => {
    for (const name of SHARED_NAMES) {
      const sharedValue = (shared as unknown as Record<string, unknown>)[name];
      expect(sharedValue, `@hadoku/shared must export ${name}`).toBeDefined();
      expect((uiTransport as unknown as Record<string, unknown>)[name], `apps/ui/.../transport.ts's ${name}`).toBe(sharedValue);
    }
  });

  it('parseClientEnvelope is the shared function too, not just the schemas it is built from', () => {
    expect(uiTransport.parseClientEnvelope).toBe(shared.parseClientEnvelope);
  });

  it('fullControlEcho is gone — fullControlFrame is the one name now (S1)', () => {
    expect('fullControlEcho' in uiTransport).toBe(false);
  });

  it('forge:seats and forge:role parse with the shared schemas: the server builds the shared types, and no schema of their own is left here', () => {
    expect(uiTransport.parseMatchSeats).toBe(shared.parseMatchSeats);
    expect(uiTransport.parseMatchRole).toBe(shared.parseMatchRole);
    for (const name of ['SeatIdentitySchema', 'MatchSeatsSchema', 'MatchRoleSchema']) expect(name in uiTransport).toBe(false);
  });

  it('MATCH_EVENTS carries forge:seats and forge:role', () => {
    expect(uiTransport.MATCH_EVENTS.seats).toBe('forge:seats');
    expect(uiTransport.MATCH_EVENTS.role).toBe('forge:role');
  });
});

describe('socketIoMatchTransport', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('holds a join until the socket connects, so its ack timeout measures the server and not the connect', () => {
    const transport = socketIoMatchTransport({ ackTimeoutMs: 5_000 });
    transport.request('forge:join', { matchId: 'm' }, () => {});
    expect(socket.sent, 'nothing leaves a socket that is not connected').toEqual([]);
    socket.connected = true;
    socket.fire('connect');
    expect(socket.sent).toEqual([{ event: 'forge:join', timeoutMs: 5_000 }]);
  });

  it('stamps each frame payload with when it came off the socket, and hangs up only after the grace', () => {
    vi.useFakeTimers();
    const transport = socketIoMatchTransport();
    const payload = { frame: 'f' };
    transport.on(uiTransport.MATCH_EVENTS.serverToClient, () => {});
    socket.fire(uiTransport.MATCH_EVENTS.serverToClient, payload);
    expect(receivedAt(payload)).toBe(Date.now());
    expect(receivedAt({ frame: 'not off a socket' })).toBeNull();
    transport.disconnect();
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS - 1);
    expect(socket.hungUp).toBe(false);
    vi.advanceTimersByTime(1);
    expect(socket.hungUp).toBe(true);
  });
});
