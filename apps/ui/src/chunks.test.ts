/*
 * Which chunk group a module lands in (`../chunks.ts`), as the build's `codeSplitting` asks it: the
 * first group whose `test` matches the module's id names its chunk.
 */
import { describe, expect, it } from 'vitest';

import { CHUNK_GROUPS } from '../chunks.ts';

const groupOf = (id: string): string | null => {
  const group = CHUNK_GROUPS.find((g) => g.test.test(id));
  if (group === undefined) return null;
  return typeof group.name === 'string' ? group.name : group.name(id);
};

const REPO = '/home/runner/work/hadoku-cardtable';

describe('the chunk groups', () => {
  it('keeps the deck cost and style tables in a chunk of their own', () => {
    expect(groupOf(`${REPO}/games/magic/packages/deck/src/library/deck-costs.generated.ts`)).toBe('deck-tables');
    expect(groupOf(`${REPO}/games/magic/packages/deck/src/library/deck-styles.generated.ts`)).toBe('deck-tables');
  });

  it('keeps each draft table in its own, and the code that reads the deck tables in none', () => {
    expect(groupOf(`${REPO}/games/magic/ui/src/draft/pool.json`)).toBe('pool');
    expect(groupOf(`${REPO}/games/magic/ui/src/draft/related.json`)).toBe('related');
    expect(groupOf(`${REPO}/games/magic/packages/deck/src/library/library.ts`)).toBeNull();
    expect(groupOf(`${REPO}/games/magic/packages/deck/src/library/build-deck-costs.ts`)).toBeNull();
  });
});
