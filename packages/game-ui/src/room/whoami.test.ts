// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const { fleet } = vi.hoisted(() => ({ fleet: { userType: 'member' as string } }));

vi.mock('@wolffm/prefs-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@wolffm/prefs-client')>()),
  whoami: () => Promise.resolve({ userId: 'u-1', userType: fleet.userType, name: 'Pat' }),
}));

import { useWhoami } from './whoami.ts';

afterEach(() => {
  cleanup();
  fleet.userType = 'member';
});

function Viewer() {
  const who = useWhoami();
  return createElement('p', { 'data-testid': 'who' }, who === 'pending' || who === null ? '' : `${who.tier} ${who.edgeTier}`);
}

describe('useWhoami', () => {
  it('reads a member as a friend, as the server’s gates do, with nothing registered, and keeps the fleet’s own tier beside it', async () => {
    render(createElement(Viewer));
    await waitFor(() => expect(screen.getByTestId('who').textContent).toBe('friend member'));
  });

  it('never promotes a guest', async () => {
    fleet.userType = 'guest';
    render(createElement(Viewer));
    await waitFor(() => expect(screen.getByTestId('who').textContent).toBe('guest guest'));
  });
});
