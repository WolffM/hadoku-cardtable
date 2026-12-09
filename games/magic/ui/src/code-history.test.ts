// @vitest-environment node
/*
 * A comment in the code says why the code is what it is, in the present tense. When and by whom it
 * changed is git's: a comment that cites a wave, a date, an item or a ruling goes stale the day the code
 * moves on, and the next reader trusts it anyway. The files named here are held to that; the sheets
 * guard (`sheet-history.test.ts`) holds Magic's sheets to the same rule (`history-comments.testing.ts`).
 */
// @reads games/magic/ui/src/play/live/LiveBoard.tsx games/magic/ui/src/play/live/match.ts
// @reads games/magic/server/src/play/auto.ts games/magic/server/src/play/stop-policy.ts games/magic/server/src/play/prompt-facts.ts
// @reads games/magic/server/src/play/visibility.ts games/magic/packages/forge-wire/src/tier-b.ts
// @reads games/magic/server/src/room/lobby.ts games/magic/server/src/room/draftRooms.ts
// @reads games/magic/server/src/play/recording/rebuild.ts games/magic/server/src/play/recording/recorder.ts
// @reads packages/game-server/src/play/recording/writer.ts
// @reads games/magic/server/src/http/routes.ts games/magic/server/src/http/table-state.ts games/magic/server/src/http/table-library.ts
// @reads games/magic/server/src/http/table-hooks.ts games/magic/server/src/http/table-start.ts
// @reads games/magic/ui/src/play/live/match-types.ts games/magic/ui/src/play/live/match-reports.ts games/magic/ui/src/play/live/match-connection.ts
// @reads games/magic/ui/src/play/live/combat.ts games/magic/ui/src/play/live/payment.ts games/magic/ui/src/play/live/presence-anchor.ts
// @reads games/magic/ui/src/screens/magic-room-ui.tsx games/magic/ui/src/screens/room-table/useRoomDeckOptions.ts
// @reads games/magic/ui/src/screens/room-table/useGauntletRoom.ts games/magic/ui/src/screens/room-table/useTournamentTable.ts
// @reads games/magic/ui/src/screens/room-table/useMatchFollow.ts
// @reads packages/game-ui/src/rooms/StreamedSeats.tsx packages/game-ui/src/rooms/latest.ts
// @reads packages/game-ui/src/rooms/screen/useRoomWrites.ts packages/game-ui/src/rooms/screen/followRoomRead.ts
// @reads packages/ui-shell/src/motion/box.ts packages/ui-shell/src/effects/index.ts packages/ui-shell/src/effects/context.ts
// @reads packages/ui-shell/src/effects/projectile.ts packages/ui-shell/src/effects/crash.ts packages/ui-shell/src/effects/arrow.ts
// @reads packages/game-ui/src/input.ts packages/game-ui/src/tile-layout.ts packages/game-ui/src/shared-hands.ts
// @reads packages/game-ui/src/pointer-presence.ts packages/game-ui/src/perf/frame-watch.ts
// @reads packages/game-ui/src/perf/scroll-watch.ts packages/game-ui/src/perf/page-frames.ts
// @reads games/magic/ui/src/play/live/useMatchSounds.ts games/magic/ui/src/play/live/useCoinToss.ts games/magic/ui/src/play/live/useFrameWatch.ts
// @reads games/magic/ui/src/play/live/useLivePanels.ts games/magic/ui/src/play/live/useMatchPrefs.ts games/magic/ui/src/play/live/useBoardLayers.ts
// @reads games/magic/ui/src/play/live/useLiveLayout.ts packages/game-ui/src/pop-out-window.ts
// @reads games/magic/ui/src/play/live/presses.ts games/magic/ui/src/play/live/stack-registry.ts
// @reads games/magic/ui/src/play/live/numbers.ts games/magic/ui/src/play/live/ram.ts games/magic/ui/src/play/live/entries.ts games/magic/ui/src/play/live/pt-impact.ts
// @reads games/magic/ui/src/play/live/departures.ts games/magic/ui/src/play/live/quake.ts games/magic/ui/src/play/live/recoil.ts games/magic/ui/src/play/live/handover-report.ts
// @reads games/magic/ui/src/play/motion.ts games/magic/ui/src/play/lift.ts games/magic/ui/src/play/live/gestures/arrow.ts games/magic/ui/src/play/live/gestures/cast.ts
// @reads games/magic/ui/src/play/live/presence.ts games/magic/ui/src/play/live/stack-relays.ts games/magic/ui/src/play/live/placed.ts
// @reads games/magic/ui/src/play/live/gestures/install.ts games/magic/ui/src/play/live/gestures/commit.ts games/magic/ui/src/play/live/gestures/index.ts
// @reads games/magic/ui/src/play/live/gestures/intent.ts games/magic/ui/src/play/live/gestures/marquee.ts games/magic/ui/src/play/live/gestures/stack.ts
// @reads games/magic/ui/src/play/live/gestures/targets.ts games/magic/ui/src/play/live/gestures/types.ts games/magic/ui/src/play/live/gestures/auto-targets.ts
// @reads packages/game-server/src/room/lobby.ts packages/game-server/src/play/placement/coordinator.ts packages/game-server/src/play/host.ts
// @reads packages/game-ui/src/room/RoomShell.tsx games/magic/server/src/play/match/forge-session.ts
// @reads games/magic/ui/src/play/live/gestures/park.ts games/magic/ui/src/play/live/gestures/tap-sweep.ts
// @reads games/magic/ui/src/play/zones.tsx games/magic/ui/src/play/stack-view.tsx games/magic/ui/src/play/CardBadges.tsx
// @reads games/magic/ui/src/play/live/view-diff.ts
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { historyCited, type Comment } from './history-comments.testing.ts';

/** The repo's root: every file below is named from it, as its `@reads` lines name it. */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

const FILES = [
  // The live table: its composition and the match it draws.
  'games/magic/ui/src/play/live/LiveBoard.tsx',
  'games/magic/ui/src/play/live/match.ts',
  'games/magic/ui/src/play/live/match-types.ts',
  'games/magic/ui/src/play/live/match-reports.ts',
  'games/magic/ui/src/play/live/match-connection.ts',
  'games/magic/ui/src/play/live/combat.ts',
  'games/magic/ui/src/play/live/payment.ts',
  'games/magic/ui/src/play/live/presence-anchor.ts',
  'games/magic/ui/src/play/live/presses.ts',
  'games/magic/ui/src/play/live/stack-registry.ts',
  // The board's effects: what a view's change is drawn as, and the arrows a gesture leaves.
  'games/magic/ui/src/play/live/numbers.ts',
  'games/magic/ui/src/play/live/ram.ts',
  'games/magic/ui/src/play/live/entries.ts',
  'games/magic/ui/src/play/live/pt-impact.ts',
  'games/magic/ui/src/play/live/departures.ts',
  'games/magic/ui/src/play/live/quake.ts',
  'games/magic/ui/src/play/live/recoil.ts',
  'games/magic/ui/src/play/live/handover-report.ts',
  'games/magic/ui/src/play/motion.ts',
  'games/magic/ui/src/play/lift.ts',
  'games/magic/ui/src/play/live/gestures/arrow.ts',
  'games/magic/ui/src/play/live/gestures/cast.ts',
  // The stack's presence and relays, the stack drawn as cards, and the pointer layer.
  'games/magic/ui/src/play/live/presence.ts',
  'games/magic/ui/src/play/live/stack-relays.ts',
  'games/magic/ui/src/play/live/placed.ts',
  'games/magic/ui/src/play/live/gestures/install.ts',
  'games/magic/ui/src/play/live/gestures/commit.ts',
  'games/magic/ui/src/play/live/gestures/index.ts',
  'games/magic/ui/src/play/live/gestures/intent.ts',
  'games/magic/ui/src/play/live/gestures/marquee.ts',
  'games/magic/ui/src/play/live/gestures/stack.ts',
  'games/magic/ui/src/play/live/gestures/targets.ts',
  'games/magic/ui/src/play/live/gestures/types.ts',
  'games/magic/ui/src/play/live/gestures/auto-targets.ts',
  'games/magic/ui/src/play/live/gestures/park.ts',
  'games/magic/ui/src/play/live/gestures/tap-sweep.ts',
  'games/magic/ui/src/play/zones.tsx',
  'games/magic/ui/src/play/stack-view.tsx',
  'games/magic/ui/src/play/CardBadges.tsx',
  'games/magic/ui/src/play/live/view-diff.ts',
  // The live board's hooks, each called where its block stands in the board.
  'games/magic/ui/src/play/live/useMatchSounds.ts',
  'games/magic/ui/src/play/live/useCoinToss.ts',
  'games/magic/ui/src/play/live/useFrameWatch.ts',
  'games/magic/ui/src/play/live/useLivePanels.ts',
  'games/magic/ui/src/play/live/useMatchPrefs.ts',
  'games/magic/ui/src/play/live/useBoardLayers.ts',
  'games/magic/ui/src/play/live/useLiveLayout.ts',
  // The room's table screen and the platform's room pieces it stands on.
  'games/magic/ui/src/screens/magic-room-ui.tsx',
  'games/magic/ui/src/screens/room-table/useRoomDeckOptions.ts',
  'games/magic/ui/src/screens/room-table/useGauntletRoom.ts',
  'games/magic/ui/src/screens/room-table/useTournamentTable.ts',
  'games/magic/ui/src/screens/room-table/useMatchFollow.ts',
  'packages/game-ui/src/rooms/StreamedSeats.tsx',
  'packages/game-ui/src/rooms/latest.ts',
  'packages/game-ui/src/rooms/screen/useRoomWrites.ts',
  'packages/game-ui/src/rooms/screen/followRoomRead.ts',
  // The table routes.
  'games/magic/server/src/http/routes.ts',
  'games/magic/server/src/http/table-state.ts',
  'games/magic/server/src/http/table-library.ts',
  'games/magic/server/src/http/table-hooks.ts',
  'games/magic/server/src/http/table-start.ts',
  // The server's interruption policy, what each seat may see, its rooms and its drafts.
  'games/magic/server/src/play/auto.ts',
  'games/magic/server/src/play/stop-policy.ts',
  'games/magic/server/src/play/prompt-facts.ts',
  'games/magic/server/src/play/visibility.ts',
  'games/magic/server/src/room/lobby.ts',
  'games/magic/server/src/room/draftRooms.ts',
  // The wire's entity frames: what each one carries to the board.
  'games/magic/packages/forge-wire/src/tier-b.ts',
  // The recording a replay is served or rebuilt from.
  'games/magic/server/src/play/recording/rebuild.ts',
  'games/magic/server/src/play/recording/recorder.ts',
  'packages/game-server/src/play/recording/writer.ts',
  // The kits a game's client imports: the effects and the box geometry, the input kit, pointer presence, the frame watch and the pop-out window.
  'packages/ui-shell/src/motion/box.ts',
  'packages/ui-shell/src/effects/index.ts',
  'packages/ui-shell/src/effects/context.ts',
  'packages/ui-shell/src/effects/projectile.ts',
  'packages/ui-shell/src/effects/crash.ts',
  'packages/ui-shell/src/effects/arrow.ts',
  'packages/game-ui/src/input.ts',
  'packages/game-ui/src/tile-layout.ts',
  'packages/game-ui/src/shared-hands.ts',
  'packages/game-ui/src/pointer-presence.ts',
  'packages/game-ui/src/perf/frame-watch.ts',
  'packages/game-ui/src/perf/scroll-watch.ts',
  'packages/game-ui/src/perf/page-frames.ts',
  'packages/game-ui/src/pop-out-window.ts',
  // The platform's room lobby, its match hosting and placement, the room chrome, and Magic's Forge session.
  'packages/game-server/src/room/lobby.ts',
  'packages/game-server/src/play/placement/coordinator.ts',
  'packages/game-server/src/play/host.ts',
  'packages/game-ui/src/room/RoomShell.tsx',
  'games/magic/server/src/play/match/forge-session.ts',
];

const isJsDoc = (kind: ts.SyntaxKind): boolean => kind >= ts.SyntaxKind.FirstJSDocNode && kind <= ts.SyntaxKind.LastJSDocNode;
const isJsxText = (kind: ts.SyntaxKind): boolean => kind === ts.SyntaxKind.JsxText || kind === ts.SyntaxKind.JsxTextAllWhiteSpaces;

/**
 * Every comment in `source` (block, JSDoc or `//`) with the line it opens on. The parser finds the
 * tokens, so a `//` or `/*` inside a string, a template, a regex or JSX text is never taken for one;
 * TypeScript's scanner reads the comments in the trivia before each token.
 */
function commentsOf(file: string, source: string): Comment[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = new Map<number, Comment>();
  const collect = (at: number): void => {
    for (const { pos, end } of [...(ts.getTrailingCommentRanges(source, at) ?? []), ...(ts.getLeadingCommentRanges(source, at) ?? [])]) {
      if (!found.has(pos)) found.set(pos, { line: tree.getLineAndCharacterOfPosition(pos).line + 1, text: source.slice(pos, end) });
    }
  };
  const visit = (node: ts.Node): void => {
    if (isJsDoc(node.kind) || isJsxText(node.kind)) return;
    if (ts.isTokenKind(node.kind)) collect(node.pos);
    else for (const child of node.getChildren(tree)) visit(child);
  };
  visit(tree);
  return [...found.values()].sort((a, b) => a.line - b.line);
}

/** Every line of a comment in `file` that cites its history, as `file:line: words`. */
const citedIn = (file: string, source: string): string[] => historyCited(file, commentsOf(file, source));

describe('the code says why, not when', () => {
  it.each(FILES)('no comment in %s cites its history', (file) => {
    expect(citedIn(file, readFileSync(join(ROOT, file), 'utf8'))).toEqual([]);
  });

  it('names every file it holds on an @reads line, so a land that changes one runs it', () => {
    const reads = readFileSync(fileURLToPath(import.meta.url), 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('// @reads '))
      .flatMap((line) => line.slice('// @reads '.length).trim().split(/\s+/));
    expect(FILES.filter((file) => !reads.includes(file))).toEqual([]);
  });

  it('a string, a template, a regex or JSX text that holds a // is not a comment', () => {
    const source = [
      "const said = 'wave 12 // in a string';",
      'const shown = `w123 // in a template ${said}`;',
      'const slashes = /\\/\\/ w123/;',
      'const text = <p>wave 12 // on the page</p>;',
      '/* w100 */ const real = 1; // wave 7',
      '',
    ].join('\n');
    expect(citedIn('fixture.tsx', source)).toEqual(['fixture.tsx:5: /* w100 */', 'fixture.tsx:5: // wave 7']);
  });
});
