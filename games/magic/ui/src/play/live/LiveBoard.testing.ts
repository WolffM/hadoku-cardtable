/*
 * The live board's test kit: a real server replaying a real game into
 * `LiveBoard` in jsdom, for `LiveBoard.test.ts`, `LiveBoard.controls.test.ts`
 * and `LiveBoard.result.test.ts`.
 *
 * A file imports this before anything else of the app's: the mocks below are
 * registered when this module loads, and a module loaded before them keeps the
 * real thing. It then calls `useLiveBoardTest()` once, at its top level, and
 * every case in it starts on a fresh frame clock with its sounds recorded, and
 * ends with the board, the match and the server taken down and every fake put
 * back.
 *
 * What a case reads or sets of the fakes is exported (`roomsClientState`,
 * `tableState`, `captured`, `soundCalls`). A case that starts its own server or
 * match hands it to the teardown through `trackServer` / `trackMatch`.
 */

import { afterEach, beforeEach, expect, vi } from 'vitest';
import { readSheet } from '@hadoku/game-ui/css-source.testing.ts';
import { createElement, Fragment, type ReactNode } from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { parseServerFrame, DELTA_TYPE, deltaKey } from '@hadoku/forge-wire';
import { deltaFrame } from '../../../../packages/forge-wire/src/frames.testing.ts';
import { setRolePlayer } from '@hadoku/game-ui/sound/index.ts';
import { withMagicGame } from '../../rooms/room-body.testing.ts';
import type { SoundEvent } from '@hadoku/ui-shell/sound';

import type { BoardLayout } from '../arrangement.ts';
import type { BoardInteraction } from '../interaction.ts';
import type { BoardView } from '../board-view.ts';

import { LiveBoard } from './LiveBoard.tsx';
import { closeMatch, type LiveMatch } from './match.ts';
import { resetFrames } from '@hadoku/ui-shell/motion';
import { CardtableSettings } from '@hadoku/game-ui/settings/Settings.tsx';
import { prefsStub } from '@hadoku/game-ui/settings/prefs-stub.testing.ts';
import { connectReplay, deliver, fixtureFrames, startReplayServer, untilMatch, type ReplayServer } from './replay-server.ts';
import type { DeckRules, SeatChoice } from '../../screens/tables.ts';
import { PAGE_CSS } from '../../page-css.testing.ts';

/** A constructed seat's rules, as the server sends them with every choice. */
export const CONSTRUCTED_RULES: DeckRules = { kind: 'standard', format: 'free' };

/*
 * `../../rooms/api.ts` is mocked so the result screen's "Main menu" path can
 * be asserted without a real HTTP call: `GameResultScreen` (`./series/GameResultScreen.tsx`)
 * calls `roomsClient().leave(roomId)`, and the result cases are the one place
 * that method is exercised. `leave.mockClear()` between tests keeps one test's
 * call out of the next's assertions.
 */
const roomsClientState = vi.hoisted(() => ({
  leave: vi.fn(async (_roomId: string) => ({ ok: true as const, room: {} as never })),
  /**
   * `get`'s answer — null by default (a plain bo1, non-pod room, which is
   * exactly what a null room reads as, `GameResultScreen`'s own defaults; the
   * same direction a room that cannot be reached falls back). The series and
   * pod cases set this to a real `RoomView`-shaped record to drive
   * `tables[0].series.phase` and `pod`.
   */
  room: null as Record<string, unknown> | null,
  /** Called after each `get` answers — a test that needs the room to move between reads sets it. */
  afterGet: null as (() => void) | null,
  gets: 0,
  /** While set, each `get` holds its answer (the room as it was when asked) until a test calls one of `held`. */
  hold: false,
  held: [] as (() => void)[],
}));
vi.mock('../../rooms/api.ts', () => ({
  roomsClient: () => ({
    leave: roomsClientState.leave,
    get: async () => {
      const room = roomsClientState.room;
      roomsClientState.gets += 1;
      roomsClientState.afterGet?.();
      if (roomsClientState.hold) await new Promise<void>((release) => roomsClientState.held.push(release));
      // A Magic room, as every room the server sends is: its own fields under `game` too.
      return room === null ? null : withMagicGame({ gameType: 'constructed-1v1', ...room });
    },
  }),
  // `DraftLobby.tsx` calls this at module scope (`poolsClient()`), and this
  // file's module graph reaches it on the way to `GameResultScreen` — nothing
  // in this file's own cases exercises the pool picker, so a minimal stub
  // that is never called is enough.
  poolsClient: () => ({
    listCubes: async () => [],
    importCube: async () => ({ ok: false as const, message: 'not used' }),
    refreshCube: async () => ({ ok: false as const, message: 'not used' }),
    deleteCube: async () => ({ ok: false as const, message: 'not used' }),
    cubeCards: async () => null,
  }),
}));

/*
 * The room feed (`@hadoku/game-ui/rooms/feed.ts`), as the server drives it: the result
 * screen reads the table once when it starts following, then only when a test
 * says the room changed (`roomPing()`) — standing in for the other player's
 * screen writing the room and the server pushing that.
 */
const feedState = vi.hoisted(() => ({ followers: new Set<() => void>() }));
vi.mock('@hadoku/game-ui/rooms/feed.ts', () => ({
  roomFeed: () => ({
    follow: (_target: unknown, refresh: () => void) => {
      refresh();
      feedState.followers.add(refresh);
      return () => feedState.followers.delete(refresh);
    },
  }),
}));
export const roomPing = (): void => {
  for (const refresh of [...feedState.followers]) refresh();
};

/*
 * The room's table, as the result screen's Rematch reads and writes it: a fake
 * `tablesClient` over one table each test sets up. `ready` writes the caller's
 * own row, as the server's `POST …/ready` does; `other` is the other player's
 * row, which a test moves by hand to stand in for their screen.
 */
const tableState = vi.hoisted(() => ({
  me: { ready: false, present: true, choice: null as SeatChoice | null },
  other: { ready: false, present: true },
  matchId: null as string | null,
  /** The table's series phase, as the table read reports it beside `matchId`. */
  phase: 'done' as string,
  startRoom: vi.fn(async (_roomId: string, _tableId?: string) => ({ ok: true as const, matchId: 'm-next00000000' })),
  startVsBot: vi.fn(async (_roomId: string, _tableId?: string, _opts?: { rematch?: boolean }) => ({ ok: true as const, matchId: 'm-bot000000000' })),
  ready: vi.fn((_roomId: string, _ready: boolean, _tableId?: string, _opts?: { rematch?: boolean }) => undefined),
  loadDeck: vi.fn((_roomId: string, _deck: unknown, _tableId?: string) => undefined),
  decks: vi.fn(() => [] as { id: string; main: { name: string; count: number }[]; sideboard: { name: string; count: number }[] }[]),
  /** The server's 409 from `PUT …/deck`'s sideboard check — null answers `{ok: true}` as usual. */
  loadDeckRefusal: null as string | null,
  /** While set, each table read holds its answer (the table as it was when asked) until a test calls one of `held`. */
  hold: false,
  held: [] as (() => void)[],
}));
vi.mock('../../screens/tables.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../screens/tables.ts')>();
  const row = (you: boolean, ready: boolean) => ({
    seat: you ? 0 : 1,
    name: you ? 'me' : 'them',
    you,
    ready,
    ...(you ? { deck: tableState.me.choice === null ? null : { name: 'Deck', rulesName: '', legal: true, issueCount: 0, choice: tableState.me.choice } } : {}),
  });
  const table = () => ({
    room: { id: 'r-1', name: 'Room', gameType: 'constructed-1v1', matchId: tableState.matchId, seats: 2, phase: tableState.phase },
    you: { player: true, leader: true },
    players: [
      ...(tableState.me.present ? [row(true, tableState.me.ready)] : []),
      ...(tableState.other.present ? [row(false, tableState.other.ready)] : []),
    ],
  });
  return {
    ...actual,
    tablesClient: () => ({
      table: async () => {
        const answer = { ok: true as const, table: table() };
        if (tableState.hold) await new Promise<void>((release) => tableState.held.push(release));
        return answer;
      },
      decks: async () => tableState.decks(),
      loadDeck: async (roomId: string, deck: unknown, tableId?: string) => {
        // Forwarded the same discipline `tables.ts`'s own `withTable` keeps on
        // the wire: an absent id is a 2-arg call, never a 3rd arg of `undefined`.
        if (tableId === undefined) tableState.loadDeck(roomId, deck);
        else tableState.loadDeck(roomId, deck, tableId);
        if (tableState.loadDeckRefusal !== null) return { ok: false as const, error: tableState.loadDeckRefusal, status: 409 };
        return { ok: true as const, table: table() };
      },
      ready: async (roomId: string, ready: boolean, tableId?: string, opts?: { rematch?: boolean }) => {
        // The row first, then the spy: a test's own implementation runs after
        // the write, the way the server's own side effects follow it.
        tableState.me.ready = ready;
        if (opts !== undefined) tableState.ready(roomId, ready, tableId, opts);
        else if (tableId === undefined) tableState.ready(roomId, ready);
        else tableState.ready(roomId, ready, tableId);
        return { ok: true as const, table: table() };
      },
      // The real server's `startRoom`/`startVsBot` put the new match id on the table itself, which the
      // next `table()` read already carries (`GameResultScreen`/`TableSideboard` read it off
      // `table.room.matchId`, not off the start call's own answer, so neither screen has to be the one
      // that asked to learn the next game exists). The spy stays the assertable call; this wrapper is
      // the one place that keeps `tableState.matchId` honest with it.
      startRoom: async (roomId: string, tableId?: string) => {
        // Forwarded at the SAME arity the caller used (`ready`'s own discipline, above): an absent
        // id is a 2-arg spy call, never a 3rd arg of `undefined`, so `toHaveBeenCalledWith('r-1')`
        // still means what it always did.
        const answer = await (tableId === undefined ? tableState.startRoom(roomId) : tableState.startRoom(roomId, tableId));
        if (answer.ok) tableState.matchId = answer.matchId;
        return answer;
      },
      startVsBot: async (roomId: string, tableId?: string, opts?: { rematch?: boolean }) => {
        const answer = await (opts !== undefined
          ? tableState.startVsBot(roomId, tableId, opts)
          : tableId === undefined
            ? tableState.startVsBot(roomId)
            : tableState.startVsBot(roomId, tableId));
        if (answer.ok) tableState.matchId = answer.matchId;
        return answer;
      },
    }),
  };
});

/*
 * `Board` is mocked to CAPTURE the props it is handed and then render the real
 * component. Two things need that and nothing else is affected: the
 * interaction contract the board reads (`selectionOpen`, `declaringAttackers`)
 * is a set of BOOLEANS, and asserting them off the DOM would be asserting what
 * the board drew rather than what `LiveBoard` handed over — and the
 * `boardLayout` prop, a string, for the same reason. Every other case still
 * renders the real board, because the wrapper delegates to it.
 */
const captured = vi.hoisted(() => ({
  interaction: null as BoardInteraction | null,
  boardLayout: null as BoardLayout | null,
}));
vi.mock('../Board.tsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../Board.tsx')>();
  return {
    ...actual,
    Board: (props: { view: BoardView; interaction: BoardInteraction; boardLayout?: BoardLayout }) => {
      captured.interaction = props.interaction;
      captured.boardLayout = props.boardLayout ?? 'single';
      return createElement(actual.Board, props);
    },
  };
});

/*
 * `@wolffm/prefs-client/react`'s `usePrefs` is mocked rather than let loose:
 * the real one reads localStorage and fetches `hadoku.me/prefs` over the
 * network, neither of which this suite may depend on. A test sets the stub's
 * row before rendering to simulate a returning viewer; every `save` lands in it
 * at once and re-renders every reader — the board and the settings panel both
 * read it, and the board applies what the panel saved from there.
 */
vi.mock('@wolffm/prefs-client/react', () => import('@hadoku/game-ui/settings/prefs-stub.testing.ts'));

/** The server and the match a case has open, closed after it. */
let server: ReplayServer | null = null;
let match: LiveMatch | null = null;

/** A case that starts its own server hands it to the teardown here, and gets it back. */
export function trackServer(s: ReplayServer): ReplayServer {
  server = s;
  return s;
}

/** A case that starts its own match hands it to the teardown here, and gets it back. */
export function trackMatch(m: LiveMatch): LiveMatch {
  match = m;
  return m;
}

/** Every sound event the table raised, recorded instead of played (jsdom has no WebAudio). */
export const soundCalls: SoundEvent[] = [];

/** Registers, for the file that calls it, the timeout and the two hooks every case runs between. */
export function useLiveBoardTest(): void {
  /*
   * Every case boots a real replay server and socket and replays a recorded
   * game into it: 0.7–2.5 s alone. Locally `vitest.config.ts` gives a test 5 s
   * (30 s on CI), and on a shared host at load 30+ a full run pushed a
   * different one of these past 5 s on five checks in a row while each passed
   * alone, 18 of 18. These files get CI's room locally too; no assertion
   * changes, only the time each is allowed.
   */
  vi.setConfig({ testTimeout: 30_000 });

  beforeEach(() => {
    resetFrames();
    soundCalls.length = 0;
    setRolePlayer({ play: (e) => void soundCalls.push(e) });
  });

  afterEach(async () => {
    setRolePlayer(null);
    cleanup();
    if (match !== null) closeMatch(match);
    match = null;
    if (server !== null) await server.close();
    server = null;
    prefsStub.reset();
    roomsClientState.leave.mockClear();
    roomsClientState.room = null;
    roomsClientState.afterGet = null;
    roomsClientState.gets = 0;
    roomsClientState.hold = false;
    roomsClientState.held = [];
    tableState.me = { ready: false, present: true, choice: null };
    tableState.other = { ready: false, present: true };
    tableState.matchId = null;
    tableState.phase = 'done';
    tableState.startRoom.mockClear();
    tableState.startVsBot.mockClear();
    tableState.ready.mockClear();
    tableState.loadDeck.mockClear();
    tableState.decks.mockClear();
    tableState.loadDeckRefusal = null;
    tableState.hold = false;
    tableState.held = [];
  });
}

/**
 * The board, mounted on the fixture's game once it has all arrived.
 *
 * `settings`: draw the settings panel beside the board, where a host's popout draws it, sharing the board's preferences.
 *
 * `wrap`: an ancestor this board renders under, for the rare case that needs one (the Settings-menu-entry
 * cases — `HostDrawsSettingsProvider`, standing in for `App.tsx`'s ambient one, which nothing here
 * otherwise provides). Identity by default.
 *
 * `watchReplay`: mount the board before the fixture is replayed, so it sees every frame — for the case
 * that reads what the board raises on a change of view (its sounds). Every other case mounts after the
 * replay and renders the game once rather than once per frame: those renders were most of each case's
 * setup, and these files are the longest the unit gate waits on.
 */
export async function liveBoard(
  playerId = 0,
  settings = false,
  wrap: (ui: ReactNode) => ReactNode = (ui) => ui,
  { watchReplay = false }: { watchReplay?: boolean } = {},
) {
  const s = (server = await startReplayServer({ playerId }));
  const m = (match = connectReplay(s));
  const mount = () => render(wrap(createElement(Fragment, null, createElement(LiveBoard, { match: m }), settings ? createElement(CardtableSettings) : null)));
  const watching = watchReplay ? mount() : null;
  await untilMatch(m, () => expect(m.stats.snapshots).toBe(1));
  // Delivery first, and only then what the delivery renders: the wait below is then about rendering,
  // not about how fast a websocket drained (`deliver` says why).
  await deliver(s, m, fixtureFrames());
  const utils = watching ?? mount();
  // The turn number is the rail's: `live-turn-n` is Forge's own counter on its own.
  await waitFor(() => expect(utils.getByTestId('live-turn-n').textContent).toBe('14'));
  return { s, m, ...utils };
}

/**
 * `forge:seats`' `waitingOn` for the OTHER seat — under
 * this fixture always seat 1, since the replay server's own snapshot always
 * answers `seat: 0` (`replay-server.ts`). `null` clears it, the same two-state
 * rule `avatarId` already follows. A case that wants "the opponent is waiting"
 * says so explicitly — see `isWaitingForOpponent`'s own note on why this is
 * not inferred from the viewer's OWN bar/ask state.
 */
export async function sendTheirWaitingOn(
  s: ReplayServer,
  m: LiveMatch,
  fact: { method: string; hostCard: string | null } | null,
): Promise<void> {
  s.sendSeats([
    { seat: 0, claimed: true, playerId: null },
    { seat: 1, claimed: true, playerId: null, ...(fact === null ? {} : { waitingOn: fact }) },
  ]);
  await untilMatch(m, () => expect(m.waitingOn?.has(1) ?? false).toBe(fact !== null));
}

/**
 * Every row of text the board draws ABOUT ITSELF, in DOM order — the status
 * line and, while the board is live, the error line. `LiveBoard` marks them
 * with `data-live-line`; three of these at once is a bug.
 */
export const lines = (container: HTMLElement): string[] =>
  [...container.querySelectorAll('[data-live-line]')].map((el) => el.textContent ?? '');

/**
 * The step the rail says the game is on. It is the only thing on the page that
 * names the phase: the rail carries the thirteen steps, and `live-turn-n` is
 * the turn number on its own.
 */
export const currentStep = (container: HTMLElement): HTMLElement | null =>
  container.querySelector<HTMLElement>('.live__step[data-current] .live__step-name');

/**
 * `.live`'s children by class, less the "Your turn" cue (`TurnCue.tsx`): the fixture replays a turn
 * beginning, so the cue is up for its 1.2 s or not depending on how fast a test runs, and it is a
 * passing moment, not part of the layout these cases pin. `ct-panel` is the trim hook (`settings/trim.ts`),
 * not a child's identity.
 */
export const standingChildren = (live: Element): string[] =>
  [...live.children].map((el) => [...el.classList].filter((c) => c !== 'ct-panel').join(' ')).filter((c) => c !== 'live__turn-cue');

/*
 * A copy of the server's sentence for a match that is gone. The UI does not
 * depend on the server package, so `MATCH_GONE_WORDS`
 * (`games/magic/server/src/play/socket.ts`) cannot be imported here; no case
 * asserts its TEXT — only that a refusal shaped like the server's parses, and
 * reaches `match-gone`.
 */
export const MATCH_GONE_MESSAGE =
  'This match is no longer running on the server — it ended when the server restarted or when Forge stopped. Nothing you did caused it. Start a new match to play again.';

/**
 * The match's sheets as text, on the page the app draws them on, in the order `LiveBoard.tsx` imports
 * them: `live.css`, the result screen, the phase rail and the action bar. Shared by the rule assertions
 * and by the canvas guard.
 */
export const liveCss = (): string =>
  [PAGE_CSS, ...['live.css', 'series/result.css', 'phase-rail.css', 'action-bar.css'].map((f) => readSheet(import.meta.dirname ?? 'games/magic/ui/src/play/live', f))].join('\n');

/**
 * Forge's stack, set to exactly these stack items. The fixture's own board has
 * two items on it (Direct Current and Fire Urchin's trigger), so a test about
 * the EMPTY-stack priority pass empties it first (the pass the pop-up's `Next
 * Phase` presses).
 */
export function stackDelta(m: LiveMatch, ids: number[] = []) {
  return parseServerFrame(deltaFrame(m.view!.seq + 1, { [String(deltaKey(DELTA_TYPE.game, 1))]: { _type: DELTA_TYPE.game, _id: 1, Stack: { t: 'list', v: ids.map((id) => ({ t: 'int', v: id })) } } }));
}

// vitest refuses an exported `vi.hoisted` declaration, so the fakes a case sets or reads are exported by name.
export { captured, roomsClientState, tableState };
