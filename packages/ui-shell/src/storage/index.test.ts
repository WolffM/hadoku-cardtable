// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { remember, remembered } from './index.ts';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const blocked = (method: 'getItem' | 'setItem' | 'removeItem'): void => {
  vi.spyOn(Storage.prototype, method).mockImplementation(() => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  });
};

describe('remembered', () => {
  it('is null when nothing is stored, and never asks parse', () => {
    const parse = vi.fn((raw: string) => raw);
    expect(remembered('t:none', parse)).toBeNull();
    expect(parse).not.toHaveBeenCalled();
  });

  it('is the stored value as parse reads it, null included', () => {
    localStorage.setItem('t:n', '7');
    expect(remembered('t:n', Number)).toBe(7);
    expect(remembered('t:n', () => null)).toBeNull();
  });

  it('is null when parse throws', () => {
    localStorage.setItem('t:json', 'not json');
    expect(remembered('t:json', (raw) => JSON.parse(raw) as unknown)).toBeNull();
  });

  it('is null when the store throws (a private window, blocked storage)', () => {
    localStorage.setItem('t:n', '7');
    blocked('getItem');
    expect(remembered('t:n', Number)).toBeNull();
  });
});

describe('remember', () => {
  it('stores the value under the key', () => {
    remember('t:v', 'on');
    expect(localStorage.getItem('t:v')).toBe('on');
  });

  it('forgets the key on null, rather than storing the word', () => {
    localStorage.setItem('t:v', 'on');
    remember('t:v', null);
    expect(localStorage.getItem('t:v')).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('swallows a store that throws on write or on forget', () => {
    blocked('setItem');
    blocked('removeItem');
    expect(() => remember('t:v', 'on')).not.toThrow();
    expect(() => remember('t:v', null)).not.toThrow();
  });
});
