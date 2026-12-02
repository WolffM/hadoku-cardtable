/*
 * One list every reader shares (`./shared-list.ts`): only the newest read or publish sets it.
 */
import { describe, expect, it } from 'vitest';

import { createSharedList } from './shared-list.ts';

/** A read per call, each answered (or refused) by hand. */
function deferredReads() {
  const reads: { answer: (items: string[]) => void; refuse: () => void }[] = [];
  const read = () =>
    new Promise<string[]>((resolve, reject) => {
      reads.push({ answer: resolve, refuse: () => reject(new Error('unreachable')) });
    });
  return { reads, read };
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i += 1) await Promise.resolve();
};

describe('createSharedList', () => {
  it('tells every reader the list a read answers, and a new reader the list at once', async () => {
    const { reads, read } = deferredReads();
    const list = createSharedList(read, 60_000);
    const first: (string[] | null)[] = [];
    list.subscribe((items) => first.push(items));
    const done = list.refresh();
    reads[0]!.answer(['a']);
    await done;
    const second: (string[] | null)[] = [];
    list.subscribe((items) => second.push(items));
    expect(first).toEqual([null, ['a']]);
    expect(second).toEqual([['a']]);
  });

  it('ends on the newer read when an older one answers after it', async () => {
    const { reads, read } = deferredReads();
    const list = createSharedList(read, 60_000);
    void list.refresh();
    void list.refresh();
    reads[1]!.answer(['newer']);
    await settle();
    reads[0]!.answer(['older']);
    await settle();
    expect(list.current()).toEqual(['newer']);
  });

  it('keeps what it has when a read fails, and is empty when the first read fails', async () => {
    const { reads, read } = deferredReads();
    const list = createSharedList(read, 60_000);
    const first = list.refresh();
    reads[0]!.refuse();
    await first;
    expect(list.current()).toEqual([]);
    const second = list.refresh();
    reads[1]!.answer(['a']);
    await second;
    const third = list.refresh();
    reads[2]!.refuse();
    await third;
    expect(list.current()).toEqual(['a']);
  });

  it('a publish shows at once, and a read begun before it cannot take it away', async () => {
    const { reads, read } = deferredReads();
    const list = createSharedList(read, 60_000);
    const before = list.refresh();
    list.publish(['published']);
    expect(list.current()).toEqual(['published']);
    reads[0]!.answer([]);
    await before;
    expect(list.current()).toEqual(['published']);
  });

  it('a reset is unread again, and a read in flight cannot fill it', async () => {
    const { reads, read } = deferredReads();
    const list = createSharedList(read, 60_000);
    list.publish(['a']);
    const before = list.refresh();
    list.reset();
    expect(list.current()).toBeNull();
    reads[0]!.answer(['stale']);
    await before;
    expect(list.current()).toBeNull();
  });
});
