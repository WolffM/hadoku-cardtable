/*
 * `readJson`, `writeJson` and `replyAs` (`./http.ts`): every client's one way to read a reply, so the
 * sentences a person reads are pinned here — the server unreachable, its own refusal, a refusal with
 * no JSON body, and a body the schema refuses.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { apiBase, readJson, replyAs, underBase, writeJson, type Fetch } from './http.ts';

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const answering = (res: () => Response): Fetch => async () => res();
const unreachable: Fetch = async () => {
  throw new TypeError('Failed to fetch');
};
const htmlPage = answering(() => new Response('<!DOCTYPE html><pre>Bad gateway</pre>', { status: 502, headers: { 'content-type': 'text/html' } }));

const Cube = z.object({ id: z.string() });

describe('readJson', () => {
  it('answers the body as the schema reads it', async () => {
    expect(await readJson('/api/cube', Cube, 'the cube', answering(() => json(200, { id: 'c-1', extra: true })))).toEqual({ id: 'c-1' });
  });

  it('throws one sentence when the server cannot be reached', async () => {
    await expect(readJson('/api/cube', Cube, 'the cube', unreachable)).rejects.toThrow(new Error('Could not reach the server.'));
  });

  it('leads the server’s own refusal with what could not be loaded', async () => {
    await expect(readJson('/api/cube', Cube, 'the cube', answering(() => json(403, { error: 'not yours' })))).rejects.toThrow(new Error('Could not load the cube: not yours.'));
  });

  it('names the status when the refusal has no JSON body', async () => {
    await expect(readJson('/api/cube', Cube, 'the cube', htmlPage)).rejects.toThrow(new Error('Could not load the cube: the server answered HTTP 502.'));
  });

  it('says what it could not read when the schema refuses the body', async () => {
    await expect(readJson('/api/cube', Cube, 'the cube', answering(() => json(200, [1, 2])))).rejects.toThrow(new Error('The server sent something this app cannot read as the cube.'));
  });

  it('takes its own wording: a null `failed` is the server’s sentence alone', async () => {
    const what = { failed: null, miss: 'Not a cube.' };
    await expect(readJson('/api/cube', Cube, what, answering(() => json(409, { error: 'busy' })))).rejects.toThrow(new Error('busy'));
    await expect(readJson('/api/cube', Cube, what, answering(() => json(200, { id: 7 })))).rejects.toThrow(new Error('Not a cube.'));
  });
});

describe('writeJson and replyAs', () => {
  it('sends the payload as JSON with the cookie, and answers the body', async () => {
    const asked: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl: Fetch = async (url, init) => {
      asked.push({ url, init });
      return json(200, { id: 'c-1' });
    };
    expect(await writeJson('/api/cube', 'PUT', { name: 'x' }, 'Could not save it', fetchImpl)).toEqual({ ok: true, data: { id: 'c-1' } });
    expect(asked[0]!.init).toMatchObject({ method: 'PUT', credentials: 'same-origin', body: '{"name":"x"}' });
  });

  it('sends no body when there is no payload', async () => {
    let init: RequestInit | undefined;
    const fetchImpl: Fetch = async (_url, i) => {
      init = i;
      return new Response(null, { status: 204 });
    };
    expect(await writeJson('/api/cube', 'DELETE', undefined, 'Could not delete it', fetchImpl)).toEqual({ ok: true, data: null });
    expect(init?.method).toBe('DELETE');
    expect(init?.body).toBeUndefined();
  });

  it('answers the same sentences a read throws', async () => {
    expect(await writeJson('/api/cube', 'POST', {}, 'Could not save it', unreachable)).toEqual({ ok: false, message: 'Could not reach the server.' });
    expect(await writeJson('/api/cube', 'POST', {}, 'Could not save it', answering(() => json(400, { error: 'too long' })))).toEqual({ ok: false, message: 'Could not save it: too long.' });
    expect(await writeJson('/api/cube', 'POST', {}, null, answering(() => json(400, { error: 'too long' })))).toEqual({ ok: false, message: 'too long' });
    expect(await writeJson('/api/cube', 'POST', {}, null, htmlPage)).toEqual({ ok: false, message: 'the server answered HTTP 502' });
  });

  it('replyAs reads the body by the schema, and keeps a refusal as it was', async () => {
    expect(replyAs({ ok: true, data: { id: 'c-1' } }, Cube, 'Not a cube.')).toEqual({ ok: true, data: { id: 'c-1' } });
    expect(replyAs({ ok: true, data: { id: 7 } }, Cube, 'Not a cube.')).toEqual({ ok: false, message: 'Not a cube.' });
    expect(replyAs({ ok: false, message: 'too long' }, Cube, 'Not a cube.')).toEqual({ ok: false, message: 'too long' });
  });
});

describe('underBase and apiBase', () => {
  it('puts a directory under the base, with or without its trailing slash, and an empty base at the root', () => {
    expect(underBase('/cardtable/', 'socket.io')).toBe('/cardtable/socket.io/');
    expect(underBase('/cardtable', 'socket.io')).toBe('/cardtable/socket.io/');
    expect(underBase('/', 'api')).toBe('/api/');
    expect(underBase('', 'api')).toBe('/api/');
  });

  it('is where /api/ is under the base', () => {
    expect(apiBase('/cardtable-ppe/')).toBe('/cardtable-ppe/api/');
    expect(apiBase('/cardtable-ppe')).toBe('/cardtable-ppe/api/');
    expect(apiBase('')).toBe('/api/');
  });
});
