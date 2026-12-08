/*
 * A UI test reads a stylesheet and fakes a box one way: through game-ui's two kits
 * (`css-source.testing.ts`, `fake-layout.testing.ts`). A suite that writes its own comment strip,
 * DOMRect literal, `styled()` or box assigned by hand is a copy that drifts from the others the first
 * time one is fixed, so none is written outside the kits but the exceptions named here.
 *
 * A live-board test boots a replay and stubs a socket one way too: through the live kit
 * (`play/live/replay-server.ts`'s `connectReplay`, `play/live/transport.testing.ts`'s
 * `stubMatchTransport`).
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
  'a hand box (stubBox)': ['.getBoundingClientRect', '= '].join(' '),
};

/** Files that may keep a copy, each with why. */
const EXCEPTIONS: Readonly<Record<string, string>> = {
  'packages/game-ui/src/css-source.testing.ts': 'the CSS kit itself',
  'packages/game-ui/src/fake-layout.testing.ts': 'the layout kit itself',
  'games/magic/ui/src/play/inspect/index.test.ts': "reserved for the tracker's inspect pass",
};
/** ui-shell sits below game-ui and cannot import it: its suites keep their own. */
const BELOW_GAME_UI = 'packages/ui-shell/';

const suites = (): string[] => uiFiles((name) => /\.(test\.tsx?|testing\.ts)$/.test(name)).filter((file) => !uiPath(file).startsWith(BELOW_GAME_UI));

/** What a suite writes when it boots a replay or stubs a socket by hand, each with the files that may and why. */
const LIVE_COPIES: Readonly<Record<string, { text: string; except: Readonly<Record<string, string>> }>> = {
  'a hand replay boot (connectReplay)': {
    text: ['transport:', 'socketIoMatchTransport('].join(' '),
    except: { 'games/magic/ui/src/play/live/match.test.ts': 'one case runs its own socket.io server, not the replay' },
  },
  'a hand MatchTransport (stubMatchTransport)': { text: [': MatchTransport', '= {'].join(' '), except: {} },
};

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

describe("the live board's tests use its kit", () => {
  it('no suite boots a replay or writes a MatchTransport by hand, and every named exception still does', () => {
    const files = new Map(suites().map((file) => [uiPath(file), readFileSync(file, 'utf8')]));
    const copies = [...files].flatMap(([path, source]) =>
      source
        .split('\n')
        .flatMap((line, i) => Object.entries(LIVE_COPIES).flatMap(([what, { text, except }]) => (line.includes(text) && !(path in except) ? [`${path}:${i + 1} ${what}`] : []))),
    );
    expect(copies).toEqual([]);
    const stale = Object.entries(LIVE_COPIES).flatMap(([what, { text, except }]) =>
      Object.keys(except).filter((path) => !(files.get(path)?.includes(text) ?? false)).map((path) => `${path} ${what}`),
    );
    expect(stale, 'an adopter takes its name off the list').toEqual([]);
  });
});
