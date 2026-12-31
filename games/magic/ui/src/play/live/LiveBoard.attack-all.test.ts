// @vitest-environment jsdom
/*
 * "All" in declare attackers (the operator, 2026-12-30: *"turning cards sideways feels really laggy.
 * especially when clicking 'All'"*). Forge's `InputAttack` takes the attackers one `selectCard` at a time,
 * and for each turns both its buttons off (`disablePrompt`, `InputAttack.java:173`), says its prompt again
 * and shows its buttons again — measured on a claw, eleven attackers took two seconds. The decision window
 * stays drawn, the same one, through every lock, pressable only between them.
 */
import { describe, expect, it } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import { parseServerFrame } from '@hadoku/forge-wire';
import { buttonsFrame, phaseDelta, promptFrame, weaklyFrame } from '../../../../packages/forge-wire/src/frames.testing.ts';
import { liveBoard, useLiveBoardTest } from './LiveBoard.testing.ts';
import { untilMatch } from './replay-server.ts';

useLiveBoardTest();

const notify = (raw: unknown) => parseServerFrame(raw);
const INPUT = 8;
const ASK = 'Select creatures to attack Bob or select player/card you wish to attack.';
const LOCK = { label1: 'Disabled', label2: 'Disabled', enable1: false, enable2: false };

/** A declare-attackers window with the viewer's first two creatures offered, its buttons live. */
async function declaring() {
  const board = await liveBoard();
  const { s, m } = board;
  const me = m.view!.players.find((p) => p.isViewer)!;
  const offered = me.battlefield.slice(0, 2).map((c) => c.id);
  s.send(notify(phaseDelta(m.view!.seq + 1, 'COMBAT_DECLARE_ATTACKERS', me.id)), INPUT);
  s.send(notify(promptFrame(ASK)), INPUT);
  s.send(notify(buttonsFrame({ label2: 'Alpha Strike' })), INPUT);
  s.send(notify(weaklyFrame(offered)), INPUT);
  await waitFor(() => expect((board.getByTestId('live-decision-ok') as HTMLButtonElement).disabled).toBe(false));
  return { ...board, offered };
}

const window = () => document.querySelector('[data-testid="live-decision-host"] section.confirm');
const ok = () => document.querySelector<HTMLButtonElement>('[data-testid="live-decision-ok"]');

describe('declaring attackers while Forge takes each one', () => {
  it('the window stays, the same one, buttons and all, through Forge’s lock on each attacker', async () => {
    const { s, m } = await declaring();
    const first = window();
    expect(first).not.toBeNull();
    for (let n = 0; n < 2; n += 1) {
      const applied = m.stats.applied;
      s.send(notify(buttonsFrame(LOCK)), INPUT);
      await untilMatch(m, () => expect(m.stats.applied).toBe(applied + 1));
      expect(window(), `attacker ${n + 1}, locked: the window is the one drawn before`).toBe(first);
      expect(ok()!.disabled, 'its buttons stay as they were drawn: no grey and back for each attacker').toBe(false);
      s.send(notify(promptFrame(ASK)), INPUT);
      s.send(notify(buttonsFrame({ label2: 'Call Back' })), INPUT);
      await untilMatch(m, () => expect(m.stats.applied).toBe(applied + 3));
      expect(window(), `attacker ${n + 1}, shown again: still the same window`).toBe(first);
      expect(ok()!.disabled).toBe(false);
    }
  });

  it('a press while Forge takes an attacker is made once Forge shows the input again, not lost and not early', async () => {
    const { s, m } = await declaring();
    const oks = () => s.clientFrames().filter((f) => f.ok && f.value.kind === 'act' && f.value.method === 'selectButtonOk').length;
    const applied = m.stats.applied;
    s.send(notify(buttonsFrame(LOCK)), INPUT);
    await untilMatch(m, () => expect(m.stats.applied).toBe(applied + 1));
    fireEvent.click(ok()!);
    expect(oks(), 'Forge is still taking the attacker: nothing sent yet').toBe(0);
    s.send(notify(promptFrame(ASK)), INPUT);
    s.send(notify(buttonsFrame({ label2: 'Call Back' })), INPUT);
    await waitFor(() => expect(oks(), 'shown again: Done Attacking goes').toBe(1));
  });

  it('a press held through a lock whose input closes is never made', async () => {
    const { s, m } = await declaring();
    const oks = () => s.clientFrames().filter((f) => f.ok && f.value.kind === 'act' && f.value.method === 'selectButtonOk').length;
    const applied = m.stats.applied;
    s.send(notify(buttonsFrame(LOCK)), INPUT);
    await untilMatch(m, () => expect(m.stats.applied).toBe(applied + 1));
    fireEvent.click(ok()!);
    s.send(notify(promptFrame('Proceed to Combat?')), INPUT + 1);
    s.send(notify(buttonsFrame({ label2: 'End Turn' })), INPUT + 1);
    await untilMatch(m, () => expect(m.stats.applied).toBe(applied + 3));
    await waitFor(() => expect(window()).not.toBeNull());
    expect(oks(), 'the press was for an input Forge closed').toBe(0);
  });

  it('a lock whose input closes instead (a choice’s last pick) ends as Forge moves on: the next input’s window opens afresh', async () => {
    const { s, m } = await declaring();
    const first = window();
    const applied = m.stats.applied;
    s.send(notify(buttonsFrame(LOCK)), INPUT);
    await untilMatch(m, () => expect(m.stats.applied).toBe(applied + 1));
    expect(window(), 'locked: still drawn').toBe(first);
    s.send(notify(promptFrame('Proceed to Combat?')), INPUT + 1);
    await untilMatch(m, () => expect(m.stats.applied).toBe(applied + 2));
    expect(window(), 'another input’s prompt: the locked window goes').toBeNull();
    s.send(notify(buttonsFrame({ label2: 'End Turn' })), INPUT + 1);
    await waitFor(() => expect(window()).not.toBeNull());
    expect(window(), 'a new window, placed as it opens, not the locked one carried over').not.toBe(first);
  });

  it('outside declare attackers, Forge turning an input off (a spell cast at priority) is no lock: the window goes', async () => {
    const board = await liveBoard();
    const { s, m } = board;
    s.send(notify(promptFrame('Priority: Alice')), INPUT);
    s.send(notify(buttonsFrame({ label2: 'End Turn' })), INPUT);
    await waitFor(() => expect(window()).not.toBeNull());
    const applied = m.stats.applied;
    s.send(notify(buttonsFrame(LOCK)), INPUT);
    await untilMatch(m, () => expect(m.stats.applied).toBe(applied + 1));
    expect(window(), 'the input is closing: nothing of it stays drawn').toBeNull();
  });

  it('a press of this seat’s own still takes the window away at once', async () => {
    const { s, m } = await declaring();
    fireEvent.click(ok()!);
    const applied = m.stats.applied;
    s.send(notify(buttonsFrame(LOCK)), INPUT);
    await untilMatch(m, () => expect(m.stats.applied).toBe(applied + 1));
    expect(window(), 'Done Attacking pressed: the window goes').toBeNull();
  });

  it('Forge waiting on no open input (its own `InputLockUI`, a bar the server names no input for) is no lock: the window goes', async () => {
    const { s, m } = await declaring();
    const applied = m.stats.applied;
    s.send(notify(buttonsFrame({ label1: '', label2: '', enable1: false, enable2: false })));
    await untilMatch(m, () => expect(m.stats.applied).toBe(applied + 1));
    expect(window()).toBeNull();
  });
});
