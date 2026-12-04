import { describe, expect, it } from 'vitest';

import { PageEventSchema } from './telemetry.ts';

describe('PageEventSchema', () => {
	it('takes a page’s frame watch and a board’s trouble', () => {
		for (const [page, kind] of [['front', 'perf'], ['draft', 'perf'], ['match', 'trouble'], ['replay', 'trouble']] as const) {
			expect(PageEventSchema.safeParse({ page, kind, data: { what: 'x' } }).success, `${page} ${kind}`).toBe(true);
		}
	});

	it('refuses a page or kind it does not know, and a nested fact', () => {
		expect(PageEventSchema.safeParse({ page: 'lobby', kind: 'perf', data: {} }).success).toBe(false);
		expect(PageEventSchema.safeParse({ page: 'match', kind: 'crash', data: {} }).success).toBe(false);
		expect(PageEventSchema.safeParse({ page: 'match', kind: 'trouble', data: { detail: { error: 'x' } } }).success).toBe(false);
	});
});
