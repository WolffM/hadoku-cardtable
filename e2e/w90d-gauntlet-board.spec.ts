/**
 * The Gauntlet's board at 1440×900. The scenario is `./w90d-gauntlet-board.ts`'s, shared with the phone spec.
 */
import { test } from '@playwright/test';

import { gauntletBoard } from './w90d-gauntlet-board.ts';

test.describe.configure({ mode: 'serial' });

test('the Gauntlet board at 1440×900: both columns on screen, no pool name or pilot clipped, the coin covers the pool, a ban and a pick are each one click', async ({ browser }) => {
  test.setTimeout(2 * 60_000);
  await gauntletBoard(browser, 'desktop');
});
