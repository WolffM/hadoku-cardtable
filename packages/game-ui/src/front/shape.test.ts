// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { appId, configureShell } from '@hadoku/ui-shell/app-id';

import { FIRST_VISIT, loadFrontShape, saveFrontShape } from './shape.ts';

afterEach(() => localStorage.clear());

describe('the front page shape, remembered per game', () => {
  it('keeps each game on the origin to its own key', () => {
    const own = appId();
    const ours = { live: false, rooms: 2, events: 1 };
    saveFrontShape(ours);
    expect(localStorage.getItem(`${own}:front-shape`)).toBe(JSON.stringify(ours));
    try {
      configureShell({ appId: 'othergame' });
      expect(loadFrontShape(), 'another game reads none of ours').toEqual(FIRST_VISIT);
      saveFrontShape({ live: true, rooms: 9, events: 0 });
    } finally {
      configureShell({ appId: own });
    }
    expect(loadFrontShape(), 'and writes none of ours').toEqual(ours);
  });
});
