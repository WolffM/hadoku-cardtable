import { describe, expect, it } from 'vitest';

import { draftedDeckId, podOfDeckId } from './deck-ids.ts';

const POD = 'r-0123456789ab';

describe('drafted deck ids', () => {
  it('names a pod as a deck and reads the pod back', () => {
    expect(draftedDeckId(POD)).toBe(`draft:${POD}`);
    expect(podOfDeckId(draftedDeckId(POD))).toBe(POD);
  });

  it('reads no pod from a library or built deck id', () => {
    expect(podOfDeckId('power-2016-1-azorius')).toBeNull();
    expect(podOfDeckId('built:5f0c1d2e-3a4b-4c5d-8e9f-0a1b2c3d4e5f')).toBeNull();
  });

  it('reads no pod from a drafted id whose pod is not a room id', () => {
    expect(podOfDeckId('draft:../../etc')).toBeNull();
    expect(podOfDeckId('draft:')).toBeNull();
    expect(podOfDeckId('draft:R-UPPER')).toBeNull();
  });
});
