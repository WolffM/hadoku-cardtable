/*
 * A `MatchTransport` with no server behind it, for a test that plays the server by hand: a refused
 * join, an unanswered one, a socket that has not come up, which the replay server never does. It
 * keeps what the board emits, the handlers it listens with and the requests waiting on an answer; the
 * test fires the socket's events and answers the requests itself. A case overrides only the methods
 * its server does differently.
 */
import type { MatchTransport } from './match-types.ts';

type OnAck = Parameters<MatchTransport['request']>[2];

export interface StubMatchTransport extends MatchTransport {
  /** Everything emitted, in order. */
  readonly sent: { event: string; payload: unknown }[];
  /** Requests (joins and resyncs) not answered yet, oldest first. */
  readonly requests: { event: string; payload: unknown; onAck: OnAck }[];
  /** Fire a socket event at every handler listening on it, in the order they were added; throws when none is. */
  fire(event: string, payload?: unknown): void;
  /** Answer the oldest request waiting, as the server would. */
  answer(response: unknown): void;
  /** Fail it, as socket.io does when its ack times out. */
  fail(err: Error): void;
}

export function stubMatchTransport(overrides: Partial<MatchTransport> = {}): StubMatchTransport {
  const handlers = new Map<string, ((payload: unknown) => void)[]>();
  const settle = (err: Error | null, response: unknown, what: string): void => {
    const waiting = stub.requests.shift();
    if (waiting === undefined) throw new Error(`nothing was waiting to ${what}`);
    waiting.onAck(err, response);
  };
  const stub: StubMatchTransport = {
    sent: [],
    requests: [],
    on: (event, handler) => void handlers.set(event, [...(handlers.get(event) ?? []), handler]),
    emit: (event, payload) => void stub.sent.push({ event, payload }),
    request: (event, payload, onAck) => void stub.requests.push({ event, payload, onAck }),
    disconnect: () => {},
    fire: (event, payload) => {
      const listening = [...(handlers.get(event) ?? [])];
      if (listening.length === 0) throw new Error(`nothing listens on ${event}`);
      for (const handler of listening) handler(payload);
    },
    answer: (response) => settle(null, response, 'answer'),
    fail: (err) => settle(err, undefined, 'fail'),
    ...overrides,
  };
  return stub;
}
