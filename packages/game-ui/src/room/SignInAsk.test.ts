// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { cleanup, render, screen } from '@testing-library/react';

import { SignInAsk } from './SignInAsk.tsx';

afterEach(cleanup);

describe('SignInAsk', () => {
  it('links through the edge’s sign-in, which keeps a signed-in visitor on its form, and back to this very page, its fragment on the sign-in’s own address', () => {
    window.history.replaceState(null, '', '/cardtable/?from=x#/room/r-0123456789ab');
    render(createElement(SignInAsk));
    const link = screen.getByTestId('guest-sign-in');
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe('/auth?switch=1&return=%2Fcardtable%2F%3Ffrom%3Dx#/room/r-0123456789ab');
    expect(link.textContent).toBe('Sign in');
  });

  it('is one line: the ask itself, no tooltip', () => {
    window.history.replaceState(null, '', '/cardtable/#/room/r-0123456789ab');
    const { container } = render(createElement(SignInAsk));
    expect(container.children).toHaveLength(1);
    expect(container.querySelector('[title]')).toBeNull();
    expect(container.textContent).toBe('Sign in to keep your results');
  });
});
