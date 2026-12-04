import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { tempDirs } from './temp-dirs.testing.ts';

const PREFIX = 'cardtable-temp-dirs-test-';
const made: string[] = [];

describe('tempDirs, while its describe runs', () => {
	const tempDir = tempDirs(PREFIX);

	it('makes a fresh directory under the system temp dir on each call, named with its prefix', async () => {
		const a = await tempDir();
		const b = await tempDir();
		made.push(a, b);
		await writeFile(join(a, 'inside.txt'), 'kept until the describe ends');
		expect(a).not.toBe(b);
		for (const dir of made) {
			expect(dirname(dir)).toBe(tmpdir());
			expect(basename(dir).startsWith(PREFIX)).toBe(true);
			expect(existsSync(dir)).toBe(true);
		}
	});
});

describe('tempDirs, after the describe that called it', () => {
	it('has removed every directory it made, with what was inside', () => {
		expect(made).toHaveLength(2);
		for (const dir of made) expect(existsSync(dir)).toBe(false);
	});
});
