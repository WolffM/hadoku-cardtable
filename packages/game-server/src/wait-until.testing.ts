import { expect, vi } from 'vitest';

/** A server test's one wait: polls `p` every 5 ms, and past `timeout` ms fails naming `label`. `p` may answer with a promise. */
export function waitUntil(p: () => boolean | Promise<boolean>, label: string, timeout = 5_000): Promise<void> {
	return vi.waitFor(async () => expect(await p(), label).toBe(true), { timeout, interval: 5 });
}
