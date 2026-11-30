import { describe, expect, it, vi } from 'vitest';

import { batchedLookup } from './lookups.ts';

describe('a batched lookup', () => {
  it('asks once for every id wanted together, at most 50 a time, and never again for one it asked', async () => {
    const asks: string[][] = [];
    const lookup = batchedLookup(async (ids) => {
      asks.push([...ids]);
      return Object.fromEntries(ids.filter((id) => id !== 'id-7').map((id) => [id, id.toUpperCase()]));
    }, 'names');
    const ids = Array.from({ length: 120 }, (_, n) => `id-${String(n)}`);
    lookup.want(ids.slice(0, 60));
    lookup.want(ids.slice(60));
    expect(lookup.get('id-1'), 'unknown until answered').toBeUndefined();
    await vi.waitFor(() => expect(lookup.version()).toBe(3));
    expect(asks.map((a) => a.length)).toEqual([50, 50, 20]);
    expect(lookup.get('id-1')).toBe('ID-1');
    expect(lookup.get('id-7'), 'one the server left out').toBeNull();
    lookup.want(['id-1', 'id-7', 'id-new']);
    await vi.waitFor(() => expect(asks).toHaveLength(4));
    expect(asks[3], 'nothing asked twice').toEqual(['id-new']);
  });

  it('answers null for every id of a failed ask, and tells its listeners', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const lookup = batchedLookup<string>(() => Promise.reject(new Error('503')), 'names');
    const heard = vi.fn();
    lookup.subscribe(heard);
    lookup.want(['a', 'b']);
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
    expect([lookup.get('a'), lookup.get('b')]).toEqual([null, null]);
    expect(lookup.version()).toBe(1);
    expect(warn).toHaveBeenCalledWith('[cardtable] the stats page could not ask for names', expect.any(Error));
    warn.mockRestore();
  });
});
