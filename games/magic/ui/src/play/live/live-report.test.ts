/*
 * What the table tells the match's log goes out one way: `reportClient(match, kind, data)`, which writes
 * the client-event envelope with the match's own id. A module that writes the envelope by hand can send
 * it for another match, or with a field the schema refuses, and nothing would say so.
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import { CLIENT_EVENT, ClientEventSchema } from '@hadoku/shared';

import { uiFiles, uiPath } from '../../ui-sources.testing.ts';
import type { MatchTransport } from './match.ts';
import { reportClient } from './match-reports.ts';

/** A transport that keeps what was emitted on it. */
function recording(): { transport: MatchTransport; sent: { event: string; payload: unknown }[] } {
  const sent: { event: string; payload: unknown }[] = [];
  return {
    sent,
    transport: {
      on: () => undefined,
      emit: (event, payload) => sent.push({ event, payload }),
      request: () => undefined,
      disconnect: () => undefined,
    },
  };
}

describe('reportClient', () => {
  it('emits one client event, carrying the match’s id', () => {
    const { transport, sent } = recording();
    reportClient({ matchId: 'match-a', transport }, 'info', { what: 'entry', via: 'room' });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.event).toBe(CLIENT_EVENT);
    const parsed = ClientEventSchema.safeParse(sent[0]!.payload);
    expect(parsed.success, 'the envelope is the schema’s').toBe(true);
    expect(sent[0]!.payload).toEqual({ matchId: 'match-a', kind: 'info', data: { what: 'entry', via: 'room' } });
  });
});

/** A write of the client-event envelope, however it is spaced. */
const WRITES = /\bemit\(\s*CLIENT_EVENT\b/g;

/**
 * The writers allowed, with why:
 * - `match-reports.ts` once, inside `reportClient` itself;
 * - `pace.ts` once: its pacer reports a held frame on the transport it wraps, past its own pacing, and
 *   it holds no match to hand `reportClient`.
 */
const WRITERS: Readonly<Record<string, number>> = {
  'games/magic/ui/src/play/live/match-reports.ts': 1,
  'games/magic/ui/src/play/live/pace.ts': 1,
};

describe('the client-event envelope has one writer', () => {
  it('no UI module writes emit(CLIENT_EVENT, …) but reportClient and the pacer', () => {
    const found: Record<string, number> = {};
    for (const file of uiFiles((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))) {
      const n = [...readFileSync(file, 'utf8').matchAll(WRITES)].length;
      if (n > 0) found[uiPath(file)] = n;
    }
    expect(found).toEqual(WRITERS);
  });

  it('match-reports.ts writes it inside reportClient', () => {
    const source = readFileSync(new URL('./match-reports.ts', import.meta.url), 'utf8');
    const body = /\nexport function reportClient\([\s\S]*?\n}\n/.exec(source)?.[0] ?? '';
    expect(body, 'match-reports.ts declares reportClient').not.toBe('');
    expect([...body.matchAll(WRITES)]).toHaveLength(1);
  });
});
