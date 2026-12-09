/**
 * The key book (`keys.ts`): each caller's key, filed under the id the room knows them by, and
 * only when the edge stamped a userId beside it; bounded, the least recently seen going first.
 */
import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { identityFromHeaders } from '../room/identity.ts';
import { createKeyBook } from './keys.ts';

describe('who a report names', () => {
	function requestWith(key: string | undefined): Request {
		// The edge stamps the key beside the userId it signs in; `user-<name>` for `k-<name>`.
		return { headers: key === undefined ? {} : { 'x-user-key': key, 'x-user-id': `user-${key.slice(2)}` } } as unknown as Request;
	}

	it('remembers a caller’s key under the id the room knows them by, bounded', () => {
		const book = createKeyBook(2);
		const next = vi.fn() as NextFunction;
		for (const key of ['k-alice', 'k-bob', 'k-carol']) book.remember(requestWith(key), {} as Response, next);
		book.remember(requestWith(undefined), {} as Response, next);
		expect(next).toHaveBeenCalledTimes(4);
		const id = (key: string) => identityFromHeaders({ 'x-user-id': `user-${key.slice(2)}` }, 'unused');
		expect(book.keyOf(id('k-alice'))).toBeNull();
		expect(book.keyOf(id('k-bob'))).toBe('k-bob');
		expect(book.keyOf(id('k-carol'))).toBe('k-carol');
	});

	it('files no key the edge stamped without a userId: that id is the socket’s, and names nobody', () => {
		const book = createKeyBook();
		book.remember({ headers: { 'x-user-key': 'k-dave' } } as unknown as Request, {} as Response, () => undefined);
		expect(book.keyOf(identityFromHeaders({}, ''))).toBeNull();
	});
});
