/**
 * The Gauntlet's board at 390×844, pressed by touch. The scenario is `./w90d-gauntlet-board.ts`'s, shared with
 * the desktop spec.
 */
import { test } from '@playwright/test';

import { PHONE } from './play/phone.ts';
import { gauntletBoard } from './w90d-gauntlet-board.ts';

test.use(PHONE);
test.describe.configure({ mode: 'serial' });

test('the Gauntlet board at 390×844: no sideways scroll, both columns on screen, no pool name or pilot clipped, 2 or 3 pool columns, the coin covers the pool, a ban and a pick are each one tap', async ({ browser }) => {
  test.setTimeout(2 * 60_000);
  await gauntletBoard(browser, 'phone');
});
