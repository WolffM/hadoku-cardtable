/*
 * Mutation evidence for three of the monkey's six flags — the ones that are
 * pure functions over an ask or a log line, and so are provable without a
 * real Forge match: feed the exact shape the flag is designed to catch, and
 * show it fires; feed the ordinary shape beside it, and show it does not.
 * The other three (`stuck`, `click-refused`, `no-finish`) are proved against
 * a real running server instead — see `docs/MONKEY.md`'s "Proof" section for
 * both halves.
 */

import { describe, expect, it } from 'vitest';

// Not re-exported from `@hadoku/forge-wire`'s own index (its `exports` map
// is `.` → `src/index.ts` alone), so this reaches the package's test fixture
// file directly — it is `export`ed there precisely to be a shared fixture.
import { SERVER_FRAME_EXAMPLES } from '../../../../packages/forge-wire/src/examples.ts';

import type { LiveMatch } from '../../../../ui/src/play/live/match.ts';

import { blockedSince, clearDeclineStreak, declineStreak, driveSeat, hasNoLegalAnswer, isBlocked, OBSERVER_GAP_MS, signatureOf, type DeclinedStreaks } from './seat-driver.ts';
import type { LiveAsk } from './random-answer.ts';
import { isRefusal, logEnd, makeLogTail, serverFlagsOf } from './run-match.ts';
import { waitSaid } from './wire-transport.ts';
import { makeRng, seedArg, seedFrom } from './rng.ts';

import { mkdtempSync, writeFileSync, appendFileSync, rmSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('hasNoLegalAnswer — flag (a)', () => {
  it('flags getChoices asking for more than it offered', () => {
    const ask = { ...(SERVER_FRAME_EXAMPLES.getChoices as object), min: 3, max: 3 } as unknown as LiveAsk;
    expect(hasNoLegalAnswer(ask)).toMatch(/getChoices wants at least 3 of 2 offered/);
  });

  it('does not flag the same ask asking for what it offered', () => {
    const ask = SERVER_FRAME_EXAMPLES.getChoices as LiveAsk;
    expect(hasNoLegalAnswer(ask)).toBeNull();
  });

  it('flags a REQUIRED chooseSingleEntityForEffect with nothing to choose', () => {
    const ask = { ...(SERVER_FRAME_EXAMPLES.chooseSingleEntityForEffect as object), optionList: [], isOptional: false } as unknown as LiveAsk;
    expect(hasNoLegalAnswer(ask)).toMatch(/offers nothing/);
  });

  it('does not flag the same shape when it is OPTIONAL (declining is legal)', () => {
    const ask = { ...(SERVER_FRAME_EXAMPLES.chooseSingleEntityForEffect as object), optionList: [], isOptional: true } as unknown as LiveAsk;
    expect(hasNoLegalAnswer(ask)).toBeNull();
  });

  it('flags chooseEntitiesForEffect asking for more than it offered', () => {
    const ask = { ...(SERVER_FRAME_EXAMPLES.chooseEntitiesForEffect as object), optionList: [], min: 1 } as unknown as LiveAsk;
    expect(hasNoLegalAnswer(ask)).toMatch(/chooseEntitiesForEffect wants at least 1 of 0 offered/);
  });
});

describe('signatureOf — what flag (b), stuck, counts as progress', () => {
  // The shape of every `stuck` in monkey run 45348742559: the seat reads one dead "Waiting for Forge AI..."
  // while the server auto-passes its priority through the AI's turn, and Forge's view keeps moving.
  const waiting = (forgeSeq: number, phase: string): LiveMatch =>
    ({
      asks: [],
      forgeSeq,
      view: { turn: 12, phase },
      prompt: 'Waiting for Forge AI...',
      buttons: { label1: 'OK', label2: 'Cancel', enable1: false, enable2: false },
      selectables: null,
    }) as unknown as LiveMatch;

  it('moves when Forge’s game moves under an unchanged wait, within a phase or across one', () => {
    expect(signatureOf(waiting(201, 'MAIN1'))).not.toBe(signatureOf(waiting(202, 'MAIN1')));
    expect(signatureOf(waiting(201, 'MAIN1'))).not.toBe(signatureOf(waiting(201, 'COMBAT_BEGIN')));
  });

  it('holds still when nothing at all changes, so a game that stopped is still flagged', () => {
    expect(signatureOf(waiting(201, 'MAIN1'))).toBe(signatureOf(waiting(201, 'MAIN1')));
  });

  // The `stuck` of sweep match m-fce02d44b3e2: discarding 8 of 15 at cleanup, one answered click every
  // 4 s, under one prompt and one selectable set — five picks in, it was flagged.
  const discarding = (picked: number[]): LiveMatch =>
    ({
      asks: [],
      forgeSeq: 412,
      view: { turn: 3, phase: 'CLEANUP' },
      prompt: 'Cleanup Phase\nSelect 8 card(s) to discard to bring your hand down to the maximum of 7 cards.',
      buttons: { label1: 'OK', label2: 'Cancel', enable1: false, enable2: false },
      selectables: { cards: new Set([104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118]), min: 8, max: 8 },
      highlighted: new Set(picked),
    }) as unknown as LiveMatch;

  it('moves with each card picked into a selection that is not yet complete', () => {
    expect(signatureOf(discarding([116]))).not.toBe(signatureOf(discarding([116, 107])));
    expect(signatureOf(discarding([116, 107]))).toBe(signatureOf(discarding([107, 116])));
  });
});

describe('blockedSince — flag (b), stuck, counts only time the driver watched', () => {
  // The two-seat run's first `stuck` (match m-e08109de0a59, turn 13): the process that drives both seats
  // spent 21 s reading another match's log, and the next tick saw 27 s with nothing changed.
  it('starts over when the driver itself was away longer than a tick can be', () => {
    expect(blockedSince({ since: 1_000, lastTick: 2_000 }, 2_000 + OBSERVER_GAP_MS + 1, false)).toBe(2_000 + OBSERVER_GAP_MS + 1);
  });

  it('keeps counting across ordinary ticks, and starts over on any change', () => {
    expect(blockedSince({ since: 1_000, lastTick: 24_940 }, 25_000, false)).toBe(1_000);
    expect(blockedSince({ since: 1_000, lastTick: 24_940 }, 25_000, true)).toBe(25_000);
  });
});

describe('isBlocked — who flag (b), stuck, waits on', () => {
  // Monkey run 45959106636, match m-d6c51357ff5a, the AI's turn 8: the server auto-passed seat 0's
  // priority step after step, Forge handed priority to the AI, and the AI took 30–44 s at each step.
  // Seat 0's input stayed live under a dead "Waiting for Forge AI..." bar the whole time.
  const seat = (over: { hasPriority: boolean; enable1?: boolean; enable2?: boolean; selectable?: number[]; asks?: unknown[] }): LiveMatch =>
    ({
      asks: over.asks ?? [],
      inputLive: true,
      forgeSeq: 352,
      view: { turn: 8, phase: 'COMBAT_BEGIN', players: [{ isViewer: true, hasPriority: over.hasPriority }, { isViewer: false, hasPriority: !over.hasPriority }] },
      prompt: 'Waiting for Forge AI...',
      buttons: { label1: 'OK', label2: 'Cancel', enable1: over.enable1 ?? false, enable2: over.enable2 ?? false },
      selectables: over.selectable === undefined ? null : { cards: new Set(over.selectable), min: 1, max: 1 },
    }) as unknown as LiveMatch;

  it('a seat waiting on the other player, nothing to press and no priority, is not what the game waits on', () => {
    expect(isBlocked(seat({ hasPriority: false }))).toBe(false);
  });

  it('a seat Forge says holds priority is blocked even with a dead bar: the softlock the flag is for', () => {
    expect(isBlocked(seat({ hasPriority: true }))).toBe(true);
  });

  it('a seat with something to press, or an ask open, is blocked whoever Forge says holds priority', () => {
    expect(isBlocked(seat({ hasPriority: false, enable1: true }))).toBe(true);
    expect(isBlocked(seat({ hasPriority: false, enable2: true }))).toBe(true);
    expect(isBlocked(seat({ hasPriority: false, selectable: [12] }))).toBe(true);
    expect(isBlocked(seat({ hasPriority: false, asks: [{ method: 'getChoices' }] }))).toBe(true);
    expect(isBlocked(seat({ hasPriority: true, enable1: true }), true)).toBe(true);
    expect(isBlocked(seat({ hasPriority: true, asks: [{ method: 'getChoices' }] }), true)).toBe(true);
  });

  // Monkey run 49082416191, match m-4bf452e03c8e, the seat's own turn 21 against Living End: the server
  // auto-passed seat 0 at Declare Attackers, Forge's host told the seat to wait ("Waiting for Forge AI..."),
  // and the AI took 60 s, then 107 s, to answer. Priority never left seat 0 in the view the seat holds:
  // Forge sent no delta while the AI thought, so the seat's own HasPriority stayed at the true it was
  // given before it passed. Three `stuck` flags, on a game that went on.
  it('a seat Forge told to wait after it last took priority is not what the game waits on, whatever its stale view says', () => {
    expect(isBlocked(seat({ hasPriority: true }), true)).toBe(false);
  });
});

describe('waitSaid — the order of a wait and the priority it ends', () => {
  // m-4bf452e03c8e's own frames on seat 0's socket, wire seq 2932–2938 and 2939's shape after them.
  const frame = (f: Record<string, unknown>): unknown => ({ matchId: 'm-4bf452e03c8e', frame: { kind: 'notify', ...f } });
  const delta = frame({ method: 'applyDelta', payload: { packet: { seq: 1607, objectDeltas: { 268435456: { _type: 1, _id: 0, HasPriority: { t: 'bool', v: true } } } } } });
  const wait = frame({ method: 'showPromptMessage', player: { kind: 'player', id: 0 }, message: 'Waiting for Forge AI...', card: null });
  const yieldWait = frame({
    method: 'showPromptMessage',
    player: { kind: 'player', id: 0 },
    message: 'Yielding until end of turn.\nYou may cancel this yield to take an action.\n\nWaiting for Forge AI...',
    card: null,
  });
  const window = frame({ method: 'showPromptMessage', player: { kind: 'player', id: 0 }, message: 'Priority: Seat 1\nTurn: 21 (Seat 1)\nPhase: Main phase, precombat\nStack: Empty', card: null });
  const deadBar = frame({ method: 'updateButtons', owner: { kind: 'player', id: 0 }, label1: 'OK', label2: 'Cancel', enable1: false, enable2: false });
  const cleared = frame({ method: 'clearWeaklySelectable' });

  const fold = (frames: unknown[]): boolean => frames.reduce<boolean>((waited, f) => waitSaid(f) ?? waited, false);

  it("a wait after the delta that gave the seat priority is Forge's word that its input ended", () => {
    expect(fold([delta, cleared, delta, cleared, wait, deadBar])).toBe(true);
    expect(fold([delta, yieldWait, deadBar])).toBe(true);
  });

  it('a delta or a window after the wait means the game moved since, and the view is current again', () => {
    expect(fold([wait, deadBar, delta])).toBe(false);
    expect(fold([wait, deadBar, window])).toBe(false);
  });

  it('only a prompt or a delta says anything about it', () => {
    expect(waitSaid(deadBar)).toBeNull();
    expect(waitSaid(cleared)).toBeNull();
    expect(waitSaid({ frame: { kind: 'notify', method: 'flashIncorrectAction' } })).toBeNull();
  });

  // The whole loop over m-4bf452e03c8e's order of frames, its clock shrunk 100-fold: the seat is auto-passed,
  // told to wait, and the AI says nothing for longer than `stuckMs`. `stuckMs` 150 ms stands for 20 s, and
  // the 600 ms silence for the AI's 60 s.
  const replay = async (frames: unknown[], waitedOf: (waited: boolean) => boolean): Promise<string[]> => {
    const match = {
      asks: [],
      inputLive: true,
      forgeSeq: 1607,
      view: { turn: 21, phase: 'COMBAT_DECLARE_ATTACKERS', players: [{ isViewer: true, hasPriority: true }, { isViewer: false, hasPriority: false }] },
      prompt: 'Waiting for Forge AI...',
      buttons: { label1: 'OK', label2: 'Cancel', enable1: false, enable2: false },
      selectables: null,
      highlighted: null,
      weaklySelectable: null,
      spent: { cards: new Set<number>() },
    } as unknown as LiveMatch;
    const waited = frames.reduce<boolean>((w, f) => waitSaid(f) ?? w, false);
    const until = Date.now() + 600;
    const { flags } = await driveSeat(
      match,
      makeRng(1),
      {
        matchId: 'm-4bf452e03c8e',
        seed: 3321375056,
        deck: { seat0: 'Mono R Prison (William Asa)', seat1: 'Living End (StormGuyisme)' },
        seat: 0,
        stuckMs: 150,
        refusals: () => 0,
        waited: () => waitedOf(waited),
        drainServerFlags: () => [],
        policy: { answer: (_rng, ask) => ({ method: ask.method, result: null, declined: true }), act: () => null },
      },
      () => Date.now() > until,
      10,
    );
    return flags.map((f) => f.kind);
  };

  it('a long AI think after the seat was told to wait raises no stuck; read the old way, the same frames did', async () => {
    const recorded = [delta, cleared, delta, cleared, wait, deadBar];
    expect(await replay(recorded, () => false)).toEqual(['stuck']);
    expect(await replay(recorded, (waited) => waited)).toEqual([]);
  });

  it('a seat given priority after the wait, with nothing to press, is still the softlock stuck is for', async () => {
    expect(await replay([wait, deadBar, delta], (waited) => waited)).toEqual(['stuck']);
  });
});

describe('declineStreak — flag (d), a loop', () => {
  it('flags the third decline of the SAME ask shape at the SAME turn and phase', () => {
    const streaks: DeclinedStreaks = new Map();
    expect(declineStreak(streaks, 'fp-1', 4, 'MAIN1').looping).toBe(false);
    expect(declineStreak(streaks, 'fp-1', 4, 'MAIN1').looping).toBe(false);
    expect(declineStreak(streaks, 'fp-1', 4, 'MAIN1').looping).toBe(true);
  });

  it('does NOT flag the same shape recurring across DIFFERENT turns (ordinary play, not a loop)', () => {
    const streaks: DeclinedStreaks = new Map();
    expect(declineStreak(streaks, 'fp-1', 4, 'MAIN1').looping).toBe(false);
    expect(declineStreak(streaks, 'fp-1', 5, 'MAIN1').looping).toBe(false);
    expect(declineStreak(streaks, 'fp-1', 6, 'MAIN1').looping).toBe(false);
  });

  it('answering (not declining) the ask resets its streak', () => {
    const streaks: DeclinedStreaks = new Map();
    declineStreak(streaks, 'fp-1', 4, 'MAIN1');
    declineStreak(streaks, 'fp-1', 4, 'MAIN1');
    clearDeclineStreak(streaks, 'fp-1');
    expect(declineStreak(streaks, 'fp-1', 4, 'MAIN1').looping).toBe(false);
  });
});

describe('makeLogTail — flag (e), server-unclassified', () => {
  it('surfaces a new ask-unanswerable/ask-unclassified line for this match, and ignores other matches and other evts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'monkey-logtail-'));
    const file = join(dir, 'server.jsonl');
    try {
      writeFileSync(file, `${JSON.stringify({ evt: 'match-created', matchId: 'm-1' })}\n`);
      const tail = makeLogTail(file);
      // A tail given no start reads the log from its first byte.
      expect(tail().map((r) => r.evt)).toEqual(['match-created']);

      appendFileSync(file, `${JSON.stringify({ evt: 'ask-unanswerable', matchId: 'm-1', method: 'chooseEntitiesForEffect' })}\n`);
      appendFileSync(file, `${JSON.stringify({ evt: 'ask-unanswerable', matchId: 'm-OTHER', method: 'confirm' })}\n`);
      appendFileSync(file, `${JSON.stringify({ evt: 'match-created', matchId: 'm-1' })}\n`);
      const rows = tail();
      expect(rows.filter((r) => r.matchId === 'm-1' && r.evt === 'ask-unanswerable')).toHaveLength(1);
      expect(rows.some((r) => r.matchId === 'm-OTHER')).toBe(true); // the filter by matchId is `run-match.ts`'s own job, not `makeLogTail`'s
      expect(rows.filter((r) => r.evt === 'match-created')).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a match's tail starts where the log ended when the match was asked for, and reads only what is appended, whatever the log's size", () => {
    const dir = mkdtempSync(join(tmpdir(), 'monkey-logtail-'));
    const file = join(dir, 'server.jsonl');
    try {
      // Three sparse GiB of an earlier run's rows: more than one read of the whole file can hold.
      writeFileSync(file, `${JSON.stringify({ evt: 'ask-unclassified', matchId: 'm-EARLIER' })}\n`);
      truncateSync(file, 3 * 2 ** 30);
      const tail = makeLogTail(file, logEnd(file));
      expect(tail()).toEqual([]);
      appendFileSync(file, `${JSON.stringify({ evt: 'match-created', matchId: 'm-1', deck: 'Œuvre' })}\n`);
      expect(tail()).toEqual([{ evt: 'match-created', matchId: 'm-1', deck: 'Œuvre' }]);
      appendFileSync(file, `${JSON.stringify({ evt: 'ask-unclassified', matchId: 'm-1' })}\n`);
      expect(tail()).toEqual([{ evt: 'ask-unclassified', matchId: 'm-1' }]);
      expect(tail()).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('holds back a torn final line until its newline arrives', () => {
    const dir = mkdtempSync(join(tmpdir(), 'monkey-logtail-'));
    const file = join(dir, 'server.jsonl');
    try {
      writeFileSync(file, '');
      const tail = makeLogTail(file);
      tail();
      appendFileSync(file, '{"evt":"ask-uncla');
      expect(tail()).toHaveLength(0);
      appendFileSync(file, `ssified","matchId":"m-1"}\n`);
      expect(tail()).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('what counts as a finding — the server handling a case by its own rule never does', () => {
  it('a turned-away click is a refusal; the server cancelling a cost nothing can pay is not', () => {
    expect(isRefusal({ frame: { kind: 'notify', method: 'flashIncorrectAction' } })).toBe(true);
    expect(isRefusal({ frame: { kind: 'notify', method: 'flashIncorrectAction', cause: 'unpayable' } })).toBe(false);
    expect(isRefusal({ frame: { kind: 'notify', method: 'showPromptMessage' } })).toBe(false);
  });

  it('flags this match’s ask-unclassified lines, not ask-unanswerable ones the server answered itself', () => {
    const rows = [
      { evt: 'ask-unanswerable', matchId: 'm-1', method: 'payment', why: 'nothing can pay {5}{B}' },
      { evt: 'ask-unclassified', matchId: 'm-1', method: 'payment' },
      { evt: 'ask-unclassified', matchId: 'm-OTHER', method: 'confirm' },
    ];
    expect(serverFlagsOf(rows, 'm-1').map((f) => f.evt)).toEqual(['ask-unclassified']);
  });
});

describe('seedArg — a printed seed reproduces its run', () => {
  it('reads the digits a run printed as that number, and anything else as a text seed', () => {
    expect(seedFrom(seedArg('2899421584')!)).toBe(2899421584);
    expect(seedArg('nightly-1')).toBe('nightly-1');
    expect(seedArg(undefined)).toBeUndefined();
  });
});
