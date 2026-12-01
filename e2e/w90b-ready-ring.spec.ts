/**
 * The ready ring at 1440×900 (desktop). The scenes and the measure are `./w90b-ready-ring.ts`'s, shared with
 * the phone spec; `[w90b-ready-ring]` lines are the evidence.
 */
import { test } from '@playwright/test';

import { draftPodRings, tableRings } from './w90b-ready-ring.ts';

test('a nine-seat draft pod, seven of eight humans ready: the ring is not clipped at 1440×900', async ({ browser }) => {
  test.setTimeout(60_000);
  await draftPodRings(browser, 'desktop');
});

test('the constructed table’s two seats share the same ring CSS: not clipped at 1440×900', async ({ browser }) => {
  test.setTimeout(60_000);
  await tableRings(browser, 'desktop');
});
