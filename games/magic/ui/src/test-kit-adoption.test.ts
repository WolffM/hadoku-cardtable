/*
 * A UI test reads a stylesheet and fakes a box one way: through game-ui's two kits
 * (`css-source.testing.ts`, `fake-layout.testing.ts`). A suite that writes its own comment strip,
 * DOMRect literal or `styled()` is a copy that drifts from the others the first time one is fixed,
 * so none is written outside the kits but the exceptions named here.
 */
// @reads games/magic/ui/src/ apps/ui/src/ packages/ui-shell/src/ packages/game-ui/src/
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { uiFiles, uiPath } from './ui-sources.testing.ts';

/** What a suite writes when it carries its own copy of a kit's helper; joined here, so this file does not match itself. */
const COPIES: Readonly<Record<string, string>> = {
  'a comment strip (withoutComments)': [String.raw`/\/\*`, String.raw`[\s\S]*?\*\//`].join(''),
  'a DOMRect literal (fakeRect)': ['toJSON:', '() =>'].join(' '),
  'a styled() (styled)': ['function', 'styled('].join(' '),
};

/** Files that may keep a copy, each with why. */
const EXCEPTIONS: Readonly<Record<string, string>> = {
  'packages/game-ui/src/css-source.testing.ts': 'the CSS kit itself',
  'packages/game-ui/src/fake-layout.testing.ts': 'the layout kit itself',
  // Owned by another lane while the kits arrive; each adopts them, and leaves this list, in its own commit.
  'games/magic/ui/src/css-truths.test.ts': 'held by the sheets lane that adds its cases beside this one',
  'games/magic/ui/src/screens/constructed.test.ts': 'held by the lane fixing its Gauntlet intermittent',
};
/** ui-shell sits below game-ui and cannot import it: its suites keep their own. */
const BELOW_GAME_UI = 'packages/ui-shell/';

const suites = (): string[] => uiFiles((name) => /\.(test\.tsx?|testing\.ts)$/.test(name)).filter((file) => !uiPath(file).startsWith(BELOW_GAME_UI));

describe("the UI's tests use the two kits", () => {
  it('no suite writes its own comment strip, DOMRect or styled()', () => {
    const copies = suites()
      .filter((file) => !(uiPath(file) in EXCEPTIONS))
      .flatMap((file) =>
        readFileSync(file, 'utf8')
          .split('\n')
          .flatMap((line, i) => Object.entries(COPIES).flatMap(([what, text]) => (line.includes(text) ? [`${uiPath(file)}:${i + 1} ${what}`] : []))),
      );
    expect(copies).toEqual([]);
  });

  it('every named exception still holds a copy, so an adopter takes its name off this list', () => {
    const held = Object.keys(EXCEPTIONS).filter((path) => !path.startsWith('packages/game-ui/'));
    const files = new Map(suites().map((file) => [uiPath(file), file]));
    expect(held.filter((path) => !files.has(path) || !Object.values(COPIES).some((text) => readFileSync(files.get(path)!, 'utf8').includes(text)))).toEqual([]);
  });
});
