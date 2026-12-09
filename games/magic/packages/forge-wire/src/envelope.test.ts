/*
 * The envelope, and the counts.
 *
 * Four things are checked here that no single tier can check on its own:
 *
 *   1. **The census.** 13 + 17 + 3 = 33, no duplicates, every modelled
 *      method has exactly one example, and the frame arrays carry exactly the
 *      census. If a tier grows a method without a frame — or a frame without a
 *      method — this is where it shows. The literals here are the only record
 *      of the census's size, so they move with it.
 *   2. **Blocking is settled, not guessed.** 13 methods block; the set of
 *      frames that carry a `callId` must equal that list exactly, and so must
 *      the reply table's keys.
 *   3. **A reply is checked against its own method.** The discriminated union
 *      leaves `result` as `unknown` because its type depends on `method`;
 *      `safeParseClientFrame`'s second pass closes that, and a `confirm`
 *      answered with a string has to fail.
 *   4. **Nothing imports from `forge/`.** An eslint rule on this package's
 *      sources (`eslint.config.js`), so it holds for the next file too.
 */

import { describe, expect, it } from 'vitest';

import {
  ABORT_REASONS,
  BLOCKING_METHODS,
  ClientAbortSchema,
  FORGE_CHANNEL,
  REPLY_SCHEMAS,
  REQUIRED_METHODS,
  formatPath,
  isBlocking,
  orThrow,
  parseClientFrame,
  parseServerFrame,
  safeParseClientFrame,
  safeParseServerEnvelope,
  safeParseServerFrame,
} from './envelope.ts';
import { CLIENT_FRAME_EXAMPLES, REPLY_EXAMPLES, SERVER_FRAME_EXAMPLES } from './examples.ts';
import { TIER_A_CLIENT_FRAMES, TIER_A_METHODS, TIER_A_SERVER_FRAMES } from './tier-a.ts';
import { TIER_B_CLIENT_FRAMES, TIER_B_METHODS, TIER_B_SERVER_FRAMES } from './tier-b.ts';
import { TIER_C_METHODS, TIER_C_SERVER_FRAMES } from './tier-c.ts';

const methodOf = (frame: { shape: { method: { value: string } } }): string => frame.shape.method.value;

describe('the census — 13 + 17 + 3 = 33', () => {
  it('counts what the wire carries, tier by tier', () => {
    expect(TIER_A_METHODS).toHaveLength(13);
    expect(TIER_B_METHODS).toHaveLength(17);
    expect(TIER_C_METHODS).toHaveLength(3);
    expect(REQUIRED_METHODS).toHaveLength(33);
  });

  it('the frame arrays carry exactly the census: 27 server frames and 6 client acts', () => {
    const server = [...TIER_A_SERVER_FRAMES, ...TIER_B_SERVER_FRAMES, ...TIER_C_SERVER_FRAMES].map(methodOf);
    const client = [...TIER_A_CLIENT_FRAMES, ...TIER_B_CLIENT_FRAMES].map(methodOf);
    expect(server).toHaveLength(27);
    expect(client).toHaveLength(6);
    expect([...server, ...client].sort()).toEqual([...REQUIRED_METHODS].sort());
  });

  it('carries Forge’s priority-time offer', () => {
    // Without these two the client has no wire answer to "what can I click
    // right now?" outside a selection, and invents one. See `tier-b.ts`.
    expect(REQUIRED_METHODS).toContain('setWeaklySelectable');
    expect(REQUIRED_METHODS).toContain('clearWeaklySelectable');
  });

  it('carries the MARK as well as the two offers', () => {
    // The third entity frame. `InputLondonMulligan` speaks per-card through
    // this one and nothing else, so without it that input reaches a seat as
    // prose and a two-button bar with no entity at all. See `tier-b.ts`.
    expect(REQUIRED_METHODS).toContain('setHighlighted');
  });

  it('names no method twice', () => {
    expect(new Set(REQUIRED_METHODS).size).toBe(33);
  });

  it('has exactly one example per Tier A/B method; Tier C is tested against captures', () => {
    const examples = [
      ...Object.keys(SERVER_FRAME_EXAMPLES),
      ...Object.keys(CLIENT_FRAME_EXAMPLES),
    ].sort();
    const modelled = [...TIER_A_METHODS, ...TIER_B_METHODS].sort();
    expect(examples).toEqual(modelled);
    expect(examples).toHaveLength(30);
  });
});

describe('blocking — the 13 that park a Forge game thread', () => {
  it('is 13 methods, all of them server→client and modelled', () => {
    expect(BLOCKING_METHODS).toHaveLength(13);
    expect(new Set(BLOCKING_METHODS).size).toBe(13);
    for (const method of BLOCKING_METHODS) {
      expect(Object.keys(SERVER_FRAME_EXAMPLES)).toContain(method);
      expect(isBlocking(method)).toBe(true);
    }
  });

  it('the frames carrying a callId are exactly the blocking ones', () => {
    const withCallId = Object.entries(SERVER_FRAME_EXAMPLES)
      .filter(([, frame]) => 'callId' in (frame as Record<string, unknown>))
      .map(([method]) => method)
      .sort();
    expect(withCallId).toEqual([...BLOCKING_METHODS].sort());
  });

  it('the frames with kind "ask" are exactly the blocking ones', () => {
    const asks = Object.entries(SERVER_FRAME_EXAMPLES)
      .filter(([, frame]) => (frame as Record<string, unknown>).kind === 'ask')
      .map(([method]) => method)
      .sort();
    expect(asks).toEqual([...BLOCKING_METHODS].sort());
  });

  it('the reply table has one entry per blocking method and no others', () => {
    expect(Object.keys(REPLY_SCHEMAS).sort()).toEqual([...BLOCKING_METHODS].sort());
    expect(Object.keys(REPLY_EXAMPLES).sort()).toEqual([...BLOCKING_METHODS].sort());
  });

  it('no client→server method blocks — ProtocolMethod.java:84-86', () => {
    for (const method of Object.keys(CLIENT_FRAME_EXAMPLES)) {
      expect([method, isBlocking(method)]).toEqual([method, false]);
    }
  });
});

describe('replies are validated against the method they answer', () => {
  it.each(BLOCKING_METHODS)('a valid %s reply parses', (method) => {
    const result = safeParseClientFrame({
      kind: 'reply',
      callId: 'c-1',
      method,
      result: REPLY_EXAMPLES[method],
    });
    expect(result.ok ? null : result.errors).toBeNull();
  });

  it('a confirm answered with a string is rejected', () => {
    const result = safeParseClientFrame({
      kind: 'reply',
      callId: 'c-1',
      method: 'confirm',
      result: 'yes',
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0].message).toContain('reply to confirm');
    expect(result.errors[0].path).toBe('$.result');
  });

  it('an order reply cannot omit rememberDecision', () => {
    expect(
      safeParseClientFrame({
        kind: 'reply',
        callId: 'c-1',
        method: 'order',
        result: { ordered: ['opt-1'] },
      }).ok,
    ).toBe(false);
  });

  it('a sideboard reply may be null — "I changed nothing"', () => {
    const result = safeParseClientFrame({
      kind: 'reply',
      callId: 'c-1',
      method: 'sideboard',
      result: null,
    });
    expect(result.ok).toBe(true);
  });

  it('a reply to a method that does not block is rejected', () => {
    expect(
      safeParseClientFrame({ kind: 'reply', callId: 'c-1', method: 'message', result: true }).ok,
    ).toBe(false);
    expect(
      safeParseClientFrame({ kind: 'reply', callId: 'c-1', method: 'concede', result: true }).ok,
    ).toBe(false);
  });

  it('a reply without a callId is rejected — an uncorrelated answer is noise', () => {
    expect(
      safeParseClientFrame({ kind: 'reply', method: 'confirm', result: true }).ok,
    ).toBe(false);
    expect(
      safeParseClientFrame({ kind: 'reply', callId: '', method: 'confirm', result: true }).ok,
    ).toBe(false);
  });
});

describe('abort — the answer to Forge’s untimed ReplyPool', () => {
  it('carries a callId and one of four reasons', () => {
    for (const reason of ABORT_REASONS) {
      expect(ClientAbortSchema.safeParse({ kind: 'abort', callId: 'c-1', reason }).success).toBe(
        true,
      );
    }
    expect(
      ClientAbortSchema.safeParse({ kind: 'abort', callId: 'c-1', reason: 'bored' }).success,
    ).toBe(false);
    expect(ClientAbortSchema.safeParse({ kind: 'abort', reason: 'timeout' }).success).toBe(false);
  });

  it('takes an optional detail and refuses anything else', () => {
    expect(
      ClientAbortSchema.safeParse({
        kind: 'abort',
        callId: 'c-1',
        reason: 'timeout',
        detail: 'no answer in 30s',
      }).success,
    ).toBe(true);
    expect(
      ClientAbortSchema.safeParse({
        kind: 'abort',
        callId: 'c-1',
        reason: 'timeout',
        retryAfter: 5,
      }).success,
    ).toBe(false);
  });

  it('parses through the client frame union', () => {
    const frame = parseClientFrame({ kind: 'abort', callId: 'c-1', reason: 'disconnected' });
    expect(frame.kind).toBe('abort');
  });
});

describe('the transport itself', () => {
  it('has one event name per direction, and they differ', () => {
    expect(FORGE_CHANNEL.serverToClient).not.toBe(FORGE_CHANNEL.clientToServer);
  });

  it('rejects junk in both directions', () => {
    for (const junk of [null, undefined, 42, 'frame', [], {}, { kind: 'notify' }]) {
      expect([junk, safeParseServerFrame(junk).ok]).toEqual([junk, false]);
      expect([junk, safeParseClientFrame(junk).ok]).toEqual([junk, false]);
    }
  });

  it('the throwing helpers name what failed', () => {
    expect(() => parseServerFrame({ kind: 'notify', method: 'nope' }, 'from bridge')).toThrow(
      /from bridge is not a valid ServerFrame/,
    );
    expect(() => parseClientFrame({ kind: 'act', method: 'nope' }, 'from browser')).toThrow(
      /from browser is not a valid ClientFrame/,
    );
  });

  it('orThrow: the value, or the label, the type and one indented line per failure', () => {
    expect(orThrow({ ok: true, value: 3 }, 'the count', 'number')).toBe(3);
    const failed = { ok: false as const, errors: [{ path: '$.a', message: 'bad' }, { path: '$.b[0]', message: 'worse' }] };
    expect(() => orThrow(failed, 'the thing', 'Widget')).toThrow(new Error('the thing is not a valid Widget:\n  $.a: bad\n  $.b[0]: worse'));
  });

  it('formatPath: a property is dotted and an index bracketed', () => {
    expect(formatPath([])).toBe('$');
    expect(formatPath(['seats', 4, 'pool'])).toBe('$.seats[4].pool');
  });

  it('a client cannot send a server frame, or the reverse', () => {
    expect(safeParseClientFrame(SERVER_FRAME_EXAMPLES.message).ok).toBe(false);
    expect(safeParseServerFrame(CLIENT_FRAME_EXAMPLES.concede).ok).toBe(false);
  });
});

describe('the envelope parse: a frame checked by its outer shape, a state frame by the tables a fold walks', () => {
  const PLAYER = '268435456';
  const turn = (t: string) => ({
    kind: 'notify',
    method: 'applyDelta',
    payload: {
      packet: { seq: 5, checksum: 0, checksumProperties: [], newObjects: {}, objectDeltas: { '805306369': { _type: 3, _id: 1, Turn: { t, v: 1 } } }, events: [] },
    },
  });
  const view = (gameView: unknown) => ({ kind: 'notify', method: 'setGameView', payload: { gameView, sequenceNumber: 1 } });

  it('accepts every server example, and is no method of the census', () => {
    for (const frame of Object.values(SERVER_FRAME_EXAMPLES)) expect([frame, safeParseServerEnvelope(frame).ok]).toEqual([frame, true]);
    expect(safeParseServerEnvelope(view({ [PLAYER]: { _type: 1, _id: 0 } })).ok).toBe(true);
    expect(REQUIRED_METHODS).toHaveLength(33);
  });

  it('refuses junk, a frame with no method, and a client frame', () => {
    for (const junk of [null, 42, 'frame', [], {}, { kind: 'notify' }, { kind: 'notify', method: '' }, { kind: 'invented', method: 'applyDelta' }, CLIENT_FRAME_EXAMPLES.concede]) {
      expect([junk, safeParseServerEnvelope(junk).ok]).toEqual([junk, false]);
    }
  });

  it('passes a state frame whose packet the full parse refuses, as the frame itself', () => {
    const broken = turn('long');
    expect(safeParseServerFrame(turn('int')).ok).toBe(true);
    expect(safeParseServerFrame(broken).ok).toBe(false);
    const outcome = safeParseServerEnvelope(broken);
    expect(outcome.ok && outcome.value).toBe(broken);
  });

  it('refuses a state frame whose tables a fold would throw part way through', () => {
    const good = turn('int');
    const packet = good.payload.packet;
    const cases = [
      { ...good, payload: { packet: { ...packet, objectDeltas: { ...packet.objectDeltas, [PLAYER]: null } } } },
      { kind: 'notify', method: 'setGameView', payload: { sequenceNumber: 1 } },
      view(null),
      view({ '805306369': { _type: 3, _id: 1 }, [PLAYER]: null }),
      { kind: 'notify', method: 'applyDelta', payload: { packet: null } },
      { ...good, payload: { packet: { ...packet, newObjects: undefined } } },
      { kind: 'ask', method: 'applyDelta', callId: 'c1', payload: { packet } },
    ];
    for (const frame of cases) expect([frame, safeParseServerEnvelope(frame).ok]).toEqual([frame, false]);
  });
});
