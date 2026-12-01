import { describe, expect, it } from 'vitest';

import { newestReleaseFile, releaseFilesNewestFirst } from './release-files.ts';

describe('newestReleaseFile', () => {
	it('compares numerically and ignores anything that is not vX.Y.Z.md', () => {
		expect(newestReleaseFile(['v0.9.0.md', 'v0.10.0.md', 'v0.10.0-rc.md', 'README.md', 'pending'])).toBe('v0.10.0.md');
		expect(newestReleaseFile(['README.md'])).toBeNull();
	});
});

describe('releaseFilesNewestFirst', () => {
	it('orders every release file by major, then minor, then patch, and drops the rest', () => {
		expect(releaseFilesNewestFirst(['v0.9.0.md', 'README.md', 'v1.0.0.md', 'v0.10.0.md', 'v0.10.2.md', 'before-releases.md'])).toEqual([
			'v1.0.0.md',
			'v0.10.2.md',
			'v0.10.0.md',
			'v0.9.0.md',
		]);
	});
});
