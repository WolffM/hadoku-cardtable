// @vitest-environment jsdom
/*
 * `frame-facts.ts`: what Magic tells game-ui's frame watch — the board's facts, the match clock as a
 * quiet node, and the work meter.
 */
import { describe, expect, it } from 'vitest';
import { pageActivity } from '@hadoku/game-ui/perf/frame-watch.ts';

import type { BoardView } from '../board-view.ts';
import { boardFacts, clockNode, FRAME_SEAMS } from './frame-facts.ts';
import { workSpent } from './work-meter.ts';

describe('the board’s frame facts', () => {
  it('count the board by side, and say whose turn it is', () => {
    const player = (id: number, isViewer: boolean, battlefield: number, handCount: number) => ({ id, isViewer, battlefield: Array.from({ length: battlefield }), handCount });
    const view = { turn: 7, phase: 'COMBAT_DAMAGE', activePlayerId: 2, stack: [{}], players: [player(1, true, 8, 4), player(2, false, 9, 6)] } as unknown as BoardView;
    expect(boardFacts(view)).toEqual({ phase: 'COMBAT_DAMAGE', turn: 7, whose: 'theirs', mine: 8, theirs: 9, hand: 4, stack: 1, waiting: 0 });
    expect(boardFacts({ ...view, pendingTriggers: [{}, {}] } as unknown as BoardView)).toMatchObject({ stack: 1, waiting: 2 });
    expect(boardFacts(null)).toEqual({ turn: -1 });
  });

  it('a match clock ticking is not the page drawing anything new', async () => {
    const clock = document.createElement('span');
    clock.className = 'match-clock';
    clock.textContent = '5:00';
    document.body.append(clock);
    await Promise.resolve();
    let wakes = 0;
    const stop = pageActivity(() => (wakes += 1), clockNode);
    for (let s = 59; s > 49; s -= 1) {
      clock.textContent = `4:${String(s)}`;
      clock.toggleAttribute('data-low', s < 52);
      await Promise.resolve();
    }
    expect(wakes, 'wakes from ten ticks of the clock').toBe(0);
    document.body.append(document.createElement('div'));
    await Promise.resolve();
    expect(wakes, 'anything else still wakes it').toBe(1);
    stop();
    clock.remove();
  });

  it('every Magic screen’s watch reads the clock as quiet and the work meter as its work', () => {
    expect(FRAME_SEAMS).toEqual({ quiet: clockNode, work: workSpent });
  });
});
