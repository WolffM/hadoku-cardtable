/**
 * The generator writes the file the draft package reads. A package that moves leaves a script that
 * resolves its output by path segments writing into a directory that no longer exists.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

import { OUT } from './gen-cube-rankings.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

it('writes the committed cube-rankings.generated.ts, into a directory that exists', () => {
  expect(existsSync(dirname(OUT))).toBe(true);
  expect(OUT).toBe(join(ROOT, 'games', 'magic', 'packages', 'draft', 'src', 'cube-rankings.generated.ts'));
  expect(existsSync(OUT)).toBe(true);
});
