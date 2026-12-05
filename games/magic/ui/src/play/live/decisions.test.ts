// @vitest-environment jsdom
/*
 * Which decision the seat is looking at, without rendering the board: `decisionsOf` on a match that a
 * real server replayed the committed fixture into over a real socket (as `match.test.ts` connects one),
 * then handed the bar, prompt and selection frames each case needs.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { DELTA_TYPE, deltaKey, parseServerFrame } from '@hadoku/forge-wire';
import { buttonsFrame, deltaFrame, promptFrame, selectablesFrame } from '../../../../packages/forge-wire/src/frames.testing.ts';

import { decisionsOf } from './decisions.ts';
import { closeMatch, liveBar, startMatch, type LiveAsk, type LiveMatch } from './match.ts';
import { socketIoMatchTransport } from './transport.ts';
import { confirmAsk, fixtureFrames, startReplayServer, until, type ReplayServer } from './replay-server.ts';

let server: ReplayServer | null = null;
let match: LiveMatch | null = null;

afterEach(async () => {
  if (match !== null) closeMatch(match);
  match = null;
  if (server !== null) await server.close();
  server = null;
});

/** The fixture's whole game, streamed into a seat's match. */
async function seated(): Promise<{ s: ReplayServer; m: LiveMatch }> {
  const s = (server = await startReplayServer());
  const m = (match = startMatch({ matchId: s.matchId, transport: socketIoMatchTransport({ url: s.url, path: '/socket.io/', transports: ['websocket'] }) }));
  await until('the join snapshot', () => m.stats.snapshots === 1);
  const frames = fixtureFrames();
  for (const f of frames) s.send(f);
  await until('the fixture applied', () => m.stats.applied >= frames.length);
  return { s, m };
}

/** Send frames, and wait until the match has applied them. */
async function apply(s: ReplayServer, m: LiveMatch, frames: readonly unknown[]): Promise<void> {
  const target = m.stats.applied + frames.length;
  for (const f of frames) s.send(parseServerFrame(f));
  await until(`${frames.length} frame(s) applied`, () => m.stats.applied >= target);
}

/** An ask the board draws; handed in, so the decisions read it rather than the match's queue. */
function anAsk(): LiveAsk {
  const frame = confirmAsk('open-ask');
  if (frame.kind !== 'ask') throw new Error('confirmAsk is an ask');
  return frame;
}

const decide = (m: LiveMatch, ask: LiveAsk | null = null, acts = true) => decisionsOf(m, acts, ask, liveBar(m));

/** The viewer's own battlefield and hand, by id. */
function cards(m: LiveMatch): { battlefield: number[]; hand: number[] } {
  const me = m.view!.players.find((p) => p.isViewer)!;
  return { battlefield: me.battlefield.map((c) => c.id), hand: (me.hand ?? []).map((c) => c.id) };
}

const GAME = String(deltaKey(DELTA_TYPE.game, 1));

describe('decisionsOf', () => {
  it('an open ask hides every bar decision', async () => {
    const { s, m } = await seated();
    const { battlefield, hand } = cards(m);
    // A parked payment: open without an ask, and none with one.
    await apply(s, m, [buttonsFrame({ label1: 'Auto' }), promptFrame('Pay {1}{U}', { card: battlefield[0]! })]);
    expect(decide(m).paying).toBe(true);
    expect(decide(m, anAsk()).paying).toBe(false);
    // The coin toss.
    await apply(s, m, [promptFrame('You have won the coin toss.'), buttonsFrame({ label1: 'Play', label2: 'Draw' })]);
    expect(decide(m).playOrDraw).toBe(true);
    expect(decide(m, anAsk()).playOrDraw).toBe(false);
    // A yes/no.
    await apply(s, m, [promptFrame('Pay 2 life?'), buttonsFrame({ label1: 'Yes', label2: 'No' })]);
    expect(decide(m).confirmPrompt).toBe(true);
    expect(decide(m, anAsk()).confirmPrompt).toBe(false);
    // A pick of a card the board does not draw, with its buttons come.
    await apply(s, m, [promptFrame('Choose a card in your hand'), selectablesFrame([hand[0]!], 1, 1), buttonsFrame({ enable1: false })]);
    expect(decide(m).selectionPopup).toBe(true);
    const asked = decide(m, anAsk());
    expect(asked.selectionKind).toBe('none');
    expect(asked.selectionPopup).toBe(false);
    expect(asked.route).toBe('none');
    expect(asked.decision).toBe(false);
    expect(asked.ownDecisionOpen, 'the ask is the seat’s own decision').toBe(true);
  });

  it('a parked mana payment is paying, and routes the bar elsewhere', async () => {
    const { s, m } = await seated();
    const { battlefield } = cards(m);
    await apply(s, m, [buttonsFrame({ label1: 'Auto', label2: 'Cancel' }), promptFrame('Pay {1}{U}', { card: battlefield[0]! })]);
    const d = decide(m);
    expect(d.paying).toBe(true);
    expect(d.route, 'the payment window owns the bar').toBe('none');
    expect(d.decision).toBe(false);
    expect(d.confirmPrompt).toBe(false);
    expect(d.ownDecisionOpen).toBe(true);
  });

  it('the coin-toss question is playOrDraw and never confirmPrompt', async () => {
    const { s, m } = await seated();
    await apply(s, m, [promptFrame('You have won the coin toss.'), buttonsFrame({ label1: 'Play', label2: 'Draw' })]);
    const d = decide(m);
    expect(d.playOrDraw).toBe(true);
    expect(d.confirmPrompt).toBe(false);
    expect(d.route).toBe('none');
    expect(d.decision).toBe(false);
    expect(d.ownDecisionOpen).toBe(true);
  });

  it('a selection pop-up waits for its own buttons', async () => {
    const { s, m } = await seated();
    const { hand } = cards(m);
    await apply(s, m, [promptFrame('Choose a card in your hand'), selectablesFrame([hand[0]!], 1, 1)]);
    const waiting = decide(m);
    expect(waiting.selectionKind).toBe('off-board');
    expect(m.selectionAwaitsBar, 'the selection came without its buttons').not.toBeNull();
    expect(waiting.selectionPopup).toBe(false);
    await apply(s, m, [buttonsFrame({ enable1: false })]);
    const drawn = decide(m);
    expect(drawn.selectionPopup).toBe(true);
    expect(drawn.route, 'the pop-up owns the bar').toBe('none');
    expect(drawn.ownDecisionOpen).toBe(true);
  });

  it('a watcher has route none and no decision', async () => {
    const { s, m } = await seated();
    const { battlefield } = cards(m);
    await apply(s, m, [promptFrame('Priority'), buttonsFrame({ label1: 'OK', label2: 'Cancel' })]);
    expect(decide(m).decision, 'the same bar is a decision to a seat').toBe(true);
    const watched = decide(m, null, false);
    expect(watched.route).toBe('none');
    expect(watched.decisionOk).toBe(false);
    expect(watched.decisionCancel).toBe(false);
    expect(watched.decision).toBe(false);
    expect(watched.ownDecisionOpen).toBe(false);
    await apply(s, m, [buttonsFrame({ label1: 'Auto' }), promptFrame('Pay {1}{U}', { card: battlefield[0]! })]);
    expect(decide(m, null, false).paying).toBe(false);
    await apply(s, m, [promptFrame('Pay 2 life?'), buttonsFrame({ label1: 'Yes', label2: 'No' })]);
    expect(decide(m, null, false).confirmPrompt).toBe(false);
  });

  it('"Yielding until end of turn" opens no decision', async () => {
    const { s, m } = await seated();
    await apply(s, m, [promptFrame('Priority'), buttonsFrame({ label1: 'OK', label2: 'Cancel' })]);
    expect(decide(m).decision, 'the same bar under another prompt is a decision').toBe(true);
    await apply(s, m, [promptFrame('Yielding until end of turn.\nYou may cancel this yield to take an action.')]);
    const d = decide(m);
    expect(d.yielding).toBe(true);
    expect(d.decisionOk).toBe(false);
    expect(d.decisionCancel).toBe(false);
    expect(d.decision).toBe(false);
  });

  it('the bottom pick holds OK with no second button', async () => {
    const { s, m } = await seated();
    await apply(s, m, [promptFrame('Return 1 card(s) to the bottom of your library'), buttonsFrame({ label1: 'OK', label2: 'Auto', enable1: false, focus1: false })]);
    const before = decide(m);
    expect(before.mulliganPick).toBe(false);
    expect(before.decisionCancel, 'Forge’s Auto is a second button outside the pick').toBe(true);
    await apply(s, m, [deltaFrame(900, { [GAME]: { _type: DELTA_TYPE.game, _id: 1, Mulligan: { t: 'bool', v: true } } })]);
    const d = decide(m);
    expect(d.mulliganPick).toBe(true);
    expect(d.decisionOk, 'OK is drawn while Forge holds it off').toBe(true);
    expect(d.decisionCancel).toBe(false);
    expect(d.decision).toBe(true);
  });
});
