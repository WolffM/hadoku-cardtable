/**
 * The ready ring at phone width (390×844), where `.pod-seats` scrolls and its own clip once cut the ring. The
 * scenes and the measure are `./w90b-ready-ring.ts`'s, shared with the desktop spec.
 */
import { test } from '@playwright/test';

import { PHONE } from './play/phone.ts';
import { draftPodRings, tableRings } from './w90b-ready-ring.ts';

test.use(PHONE);

test('a nine-seat draft pod, eight humans ready: the ring never spills past the scroller’s own clip, at phone width', async ({ browser }) => {
  test.setTimeout(60_000);
  await draftPodRings(browser, 'phone');
});

test('the constructed table’s two seats share the same ring CSS: not clipped at phone width', async ({ browser }) => {
  test.setTimeout(60_000);
  await tableRings(browser, 'phone');
});
