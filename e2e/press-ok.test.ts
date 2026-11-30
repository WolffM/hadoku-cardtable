/**
 * `pressOkWhileAsking` presses a bar again when its first press was not taken — against stand-in pages, no browser.
 *
 *   node --test press-ok.test.ts
 *
 * In watcher.spec (run 46462054832) alice clicked Goblin Guide to attack and pressed Done Attacking 1 ms later. The
 * server refused that press (`press-refused`: the click had greyed the bar, Forge had not re-armed it yet) and Forge
 * re-armed the same bar 5 ms after: her board showed exactly what it showed before the press, OK enabled. Keyed on
 * the board's words, every later read was 'pressed-before' (686 of them) until the grind timed out.
 */

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import type { Page } from '@playwright/test';

import { pressOkWhileAsking } from './play/board.ts';

/** A page whose `readAsking` shows `shows.now`, presses only what it still shows, and counts its presses. */
function standIn(now: string): { page: Page; shows: { now: string }; presses: string[] } {
  const shows = { now };
  const presses: string[] = [];
  const page = {
    evaluate: async (_fn: unknown, arg: { press: string | null }) => {
      const button = (JSON.parse(shows.now) as (string | null)[])[1] !== null;
      const pressed = button && arg.press === shows.now;
      if (pressed) presses.push(shows.now);
      return { now: shows.now, pressed, button };
    },
  } as unknown as Page;
  return { page, shows, presses };
}

const attack = JSON.stringify(['Select creatures to attack.', 'Done Attacking', null, null, 'COMBAT_DECLARE_ATTACKERS', '1']);
const greyed = JSON.stringify(['Select creatures to attack.', null, null, null, 'COMBAT_DECLARE_ATTACKERS', '1']);

test('a press the bar never took is made again once the same bar has stood a while', async () => {
  mock.timers.enable({ apis: ['Date'], now: 0 });
  try {
    const { page, presses } = standIn(attack);
    assert.equal(await pressOkWhileAsking(page, attack), 'pressed');
    // The same bar, an instant later: the press may still be on its way, so it is not made twice.
    mock.timers.tick(40);
    assert.equal(await pressOkWhileAsking(page, attack), 'pressed-before');
    // Still the very same bar, OK still live, well past a round trip: the press was not taken.
    mock.timers.tick(2_000);
    assert.equal(await pressOkWhileAsking(page, attack), 'pressed');
    assert.equal(presses.length, 2);
  } finally {
    mock.timers.reset();
  }
});

test('a bar that greys and comes back in the same words is a new bar, pressed at once', async () => {
  mock.timers.enable({ apis: ['Date'], now: 0 });
  try {
    const { page, shows, presses } = standIn(attack);
    assert.equal(await pressOkWhileAsking(page, attack), 'pressed');
    shows.now = greyed;
    assert.equal(await pressOkWhileAsking(page, greyed), 'no-button');
    shows.now = attack;
    mock.timers.tick(40);
    assert.equal(await pressOkWhileAsking(page, attack), 'pressed');
    assert.equal(presses.length, 2);
  } finally {
    mock.timers.reset();
  }
});

test('another prompt in the same words is its own prompt', async () => {
  const later = JSON.stringify(['Select creatures to attack.', 'Done Attacking', null, null, 'COMBAT_DECLARE_ATTACKERS', '3']);
  const { page, shows } = standIn(attack);
  assert.equal(await pressOkWhileAsking(page, attack), 'pressed');
  shows.now = later;
  assert.equal(await pressOkWhileAsking(page, later), 'pressed');
});

test('a bar is never pressed twice inside one round trip', async () => {
  mock.timers.enable({ apis: ['Date'], now: 0 });
  try {
    const { page, presses } = standIn(attack);
    assert.equal(await pressOkWhileAsking(page, attack), 'pressed');
    for (let i = 0; i < 10; i++) {
      mock.timers.tick(40);
      assert.equal(await pressOkWhileAsking(page, attack), 'pressed-before');
    }
    assert.equal(presses.length, 1);
  } finally {
    mock.timers.reset();
  }
});
