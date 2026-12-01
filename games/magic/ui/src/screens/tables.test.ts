/*
 * The table id every `TablesClient` call now takes (wave 72 §Q, "the UI
 * clients don't speak tables"): `routes.ts`'s wire contract is `?table=` on
 * the GET and a `table` body field everywhere else, absent meaning the room's
 * first table. This file only proves the plumbing — that a given id reaches
 * the request exactly that way, and an omitted one leaves the request
 * byte-for-byte what a pre-wave-72 caller always sent. The table views
 * themselves are already covered end to end by `constructed.test.ts`.
 */

import { describe, expect, it } from 'vitest';

import type { Fetch } from '@hadoku/game-ui/http.ts';
import { tablesClient } from './tables.ts';

interface Call {
  url: string;
  body: unknown;
}

function stub(calls: Call[]): Fetch {
  return async (url, init) => {
    calls.push({ url: String(url), body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ room: { id: 'r-1', name: 'x', gameType: 'constructed-1v1', matchId: null, seats: 2 }, you: { player: false, leader: false }, players: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
}

describe('TablesClient — the table id every call takes', () => {
  it('table(): an id is a `?table=` query param; omitted leaves the URL as it always was', async () => {
    const calls: Call[] = [];
    const client = tablesClient(stub(calls), '/api/');
    await client.table('r-1');
    expect(calls[0]!.url).toBe('/api/tables/rooms/r-1');
    await client.table('r-1', 't-abc12345');
    expect(calls[1]!.url).toBe('/api/tables/rooms/r-1?table=t-abc12345');
  });

  it.each([
    ['loadDeck', (c: ReturnType<typeof tablesClient>, id?: string) => c.loadDeck('r-1', { library: 'd-1' }, id), { deck: { library: 'd-1' } }],
    ['ready', (c: ReturnType<typeof tablesClient>, id?: string) => c.ready('r-1', true, id), { ready: true }],
    ['ready, pressed as a Rematch', (c: ReturnType<typeof tablesClient>, id?: string) => c.ready('r-1', true, id, { rematch: true }), { ready: true, rematch: true }],
    ['sit', (c: ReturnType<typeof tablesClient>, id?: string) => c.sit('r-1', id), {}],
    ['stand', (c: ReturnType<typeof tablesClient>, id?: string) => c.stand('r-1', id), {}],
  ] as const)('%s: a given id is a `table` body field; omitted sends no such key at all', async (_name, call, baseBody) => {
    const calls: Call[] = [];
    const client = tablesClient(stub(calls), '/api/');
    await call(client, undefined);
    expect(calls[0]!.body).toEqual(baseBody);
    expect(Object.keys(calls[0]!.body as object)).not.toContain('table');
    await call(client, 't-abc12345');
    expect(calls[1]!.body).toEqual({ ...baseBody, table: 't-abc12345' });
  });

  it('startRoom and startVsBot: the same `table` body field on `POST /api/play/matches`', async () => {
    const calls: Call[] = [];
    const matchStub: Fetch = async (url, init) => {
      calls.push({ url: String(url), body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ matchId: 'm-1' }), { status: 201, headers: { 'content-type': 'application/json' } });
    };
    const client = tablesClient(matchStub, '/api/');
    await client.startRoom('r-1');
    expect(calls[0]!.body).toEqual({ room: 'r-1' });
    await client.startRoom('r-1', 't-abc12345');
    expect(calls[1]!.body).toEqual({ room: 'r-1', table: 't-abc12345' });
    await client.startVsBot('r-1', 't-abc12345');
    expect(calls[2]!.body).toEqual({ room: 'r-1', bot: true, table: 't-abc12345' });
    await client.startVsBot('r-1', undefined, { rematch: true });
    expect(calls[3]!.body, 'a Rematch says so').toEqual({ room: 'r-1', bot: true, rematch: true });
  });

  it('startVsBot: a 200 is the match already running at the table — a board room entered again opens it', async () => {
    const running: Fetch = async () => new Response(JSON.stringify({ matchId: 'm-live' }), { status: 200, headers: { 'content-type': 'application/json' } });
    expect(await tablesClient(running, '/api/').startVsBot('r-1')).toEqual({ ok: true, matchId: 'm-live' });
  });

  it('a start the server could not make is refused in its words — a 503 with a JSON error, or a status for a page that is not JSON', async () => {
    const words = 'the server could not start Forge: no space left on its disk';
    const unavailable: Fetch = async () => new Response(JSON.stringify({ error: words }), { status: 503, headers: { 'content-type': 'application/json' } });
    for (const start of [(c: ReturnType<typeof tablesClient>) => c.startRoom('r-1'), (c: ReturnType<typeof tablesClient>) => c.startVsBot('r-1')]) {
      expect(await start(tablesClient(unavailable, '/api/'))).toEqual({ ok: false, error: words, seats: null });
    }
    const htmlPage: Fetch = async () => new Response('<!DOCTYPE html><pre>Error: ENOSPC</pre>', { status: 500, headers: { 'content-type': 'text/html' } });
    expect(await tablesClient(htmlPage, '/api/').startRoom('r-1')).toEqual({ ok: false, error: 'the server answered HTTP 500', seats: null });
  });
});

describe('TablesClient — an answer is read with the wire\'s schema, never cast', () => {
  const answering = (body: unknown, status = 200): Fetch => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const ERA = { id: '2010-07-16', name: 'Standard (M11)', effective: '2010-07-16', sets: ['M11'], banned: [], cardCount: 1477, source: 'x', family: 'standard' };
  const VERDICT = { deckName: 'Jund', rulesName: 'Standard (M11)', legal: false, issues: [{ kind: 'banned', message: 'plays a banned card', cardName: 'Jace', count: 4, limit: 0 }], note: null };

  it('formats(): a row with no `family` is refused, naming the field', async () => {
    const { family: _family, ...noFamily } = ERA;
    await expect(tablesClient(answering({ formats: [ERA, noFamily] }), `/f${Math.random()}/`).formats()).rejects.toThrow(/\$\[1\]\.family/);
    expect(await tablesClient(answering({ formats: [ERA] }), `/f${Math.random()}/`).formats()).toEqual([ERA]);
  });

  it('check(): an issue of a kind the server never sends is refused', async () => {
    await expect(tablesClient(answering({ ...VERDICT, issues: [{ ...VERDICT.issues[0], kind: 'too-shiny' }] }), '/api/').check({ deck: { library: 'd-1' }, rules: { kind: 'free' } })).rejects.toThrow(/issues\[0\]\.kind/);
    expect(await tablesClient(answering(VERDICT), '/api/').check({ deck: { library: 'd-1' }, rules: { kind: 'free' } })).toEqual(VERDICT);
  });

  it('table(): a 200 that is not a table is refused in words that name the field, as any refusal is', async () => {
    const outcome = await tablesClient(answering({ room: { id: 'r-1' }, you: { player: true, leader: true }, players: [] }), '/api/').table('r-1');
    expect(outcome.ok).toBe(false);
    expect(outcome.ok ? '' : outcome.error).toMatch(/not a table: \$\.room\.name/);
  });

  it('start(): a refused start\'s verdicts are read per seat', async () => {
    const refused = await tablesClient(answering({ error: 'seat 1 is not legal', seats: [VERDICT, VERDICT] }, 422), '/api/').start('ai', [
      { deck: { library: 'd-1' }, rules: { kind: 'free' } },
      { deck: { library: 'd-2' }, rules: { kind: 'free' } },
    ]);
    expect(refused).toEqual({ ok: false, error: 'seat 1 is not legal', seats: [VERDICT, VERDICT] });
  });
});
