/*
 * `sendPageTrouble` (`./page-trouble.ts`): a board's trouble reaches the page-event route in the shape
 * the server takes, whatever the board put in its facts.
 */
import { describe, expect, it } from 'vitest';
import { PAGE_EVENT_PATH, PageEventSchema } from '@hadoku/platform-wire/telemetry';

import { apiUrl, type Fetch } from './http.ts';
import { sendPageTrouble, troubleData } from './page-trouble.ts';

const SOURCE = { matchId: 'm-0123456789ab', ui: 'v0.1.0+abc' };

describe('sendPageTrouble', () => {
  it('posts a trouble page event to the page-event route, kept alive past an unload', async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    const fetchImpl: Fetch = async (url, init) => {
      sent.push({ url, init: init ?? {} });
      return new Response(null, { status: 204 });
    };
    sendPageTrouble('replay', 'player-error', { error: 'x', at: 1200 }, SOURCE, fetchImpl);
    await Promise.resolve();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(apiUrl(PAGE_EVENT_PATH));
    expect(sent[0]!.init).toMatchObject({ method: 'POST', keepalive: true });
    expect(JSON.parse(String(sent[0]!.init.body))).toEqual({
      page: 'replay',
      kind: 'trouble',
      data: { what: 'player-error', matchId: 'm-0123456789ab', ui: 'v0.1.0+abc', error: 'x', at: 1200 },
    });
  });

  it('clips a 200-character error, so the server takes it rather than refusing the whole report', () => {
    const data = troubleData('connect-error', { message: 'e'.repeat(200) }, SOURCE);
    expect(data.message).toBe('e'.repeat(80));
    expect(PageEventSchema.safeParse({ page: 'match', kind: 'trouble', data }).success).toBe(true);
  });

  it('flattens a nested fact to its text, leaves out an absent one, and keeps what, the match and the build ahead of any number of facts', () => {
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${i}`, i]));
    const data = troubleData('no-snapshot', { tally: { drawn: 3, missing: 1 }, lastError: null, gone: undefined, ['k'.repeat(40)]: true, ...many }, { matchId: null, ui: 'v1' });
    expect(data.tally).toBe('{"drawn":3,"missing":1}');
    expect(data).not.toHaveProperty('lastError');
    expect(data).not.toHaveProperty('gone');
    expect(data).not.toHaveProperty('matchId');
    expect(data['k'.repeat(32)]).toBe(true);
    expect(Object.keys(data)).toHaveLength(16);
    expect(data).toMatchObject({ what: 'no-snapshot', ui: 'v1' });
    expect(PageEventSchema.safeParse({ page: 'match', kind: 'trouble', data }).success).toBe(true);
  });
});
