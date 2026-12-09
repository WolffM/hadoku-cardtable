// @vitest-environment node
/*
 * The match driver and the modules beside it import one another one way only: a module `match.ts`
 * imports never imports it back at run time, nor imports a module that does. A type import is erased
 * before anything runs, so it is exempt.
 */
// @reads games/magic/ui/src/play/live/match.ts games/magic/ui/src/play/live/match-types.ts games/magic/ui/src/play/live/transport.ts games/magic/ui/src/play/live/match-reports.ts games/magic/ui/src/play/live/payment.ts games/magic/ui/src/play/live/combat.ts games/magic/ui/src/play/live/presses.ts games/magic/ui/src/play/live/match-connection.ts
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** The driver and every module cut from it. */
const MODULES = ['match.ts', 'match-types.ts', 'transport.ts', 'match-reports.ts', 'payment.ts', 'combat.ts', 'presses.ts', 'match-connection.ts'];
/** The modules above the driver: they import it, so it never loads them. */
const ABOVE = ['presses.ts'];

const read = (file: string): string => readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');

/** Every module `source` loads when it runs: each import, bare import or re-export but a type-only one, over as many lines as it takes. */
const RUNTIME_IMPORT = /^(?:import|export)\s+(?!type\b)(?:[^;']*?\bfrom\s+)?'([^']+)'/gm;

/** The modules among {@link MODULES} that `file` loads when it runs. */
function runtimeImports(file: string): string[] {
  return [...new Set([...read(file).matchAll(RUNTIME_IMPORT)].map((m) => m[1]!.replace(/^\.\//, '')))].filter((f) => MODULES.includes(f));
}

/** Every import cycle among {@link MODULES}, each as the path that closes it. */
function cycles(): string[] {
  const edges = new Map(MODULES.map((m) => [m, runtimeImports(m)]));
  const found: string[] = [];
  const walk = (at: string, path: string[]): void => {
    for (const next of edges.get(at) ?? []) {
      if (next === path[0]) found.push([...path, next].join(' → '));
      else if (!path.includes(next) && next > path[0]!) walk(next, [...path, next]);
    }
  };
  for (const m of MODULES) walk(m, [m]);
  return found;
}

describe('the match modules', () => {
  it('import one another without a cycle', () => {
    expect(cycles()).toEqual([]);
  });

  it('are each loaded by the driver, but the types, which load nothing', () => {
    expect(runtimeImports('match.ts').sort()).toEqual(MODULES.filter((m) => m !== 'match.ts' && m !== 'match-types.ts' && !ABOVE.includes(m)).sort());
    expect([...read('match-types.ts').matchAll(RUNTIME_IMPORT)].map((m) => m[1])).toEqual([]);
  });
});
