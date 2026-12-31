// @vitest-environment jsdom
/*
 * A choice of several cards, picked one at a time (the operator, 2026-12-30: Smokestack's sacrifice of
 * four, *"i pick one and then i see a brief flash before being able to select the next one"*). Forge's
 * one input (`InputSelectCardsFromList`, `PlayerControllerHuman.choosePermanentsTo`) answers each pick
 * with its offer again (`InputBase.showSelection`), then its prompt and its buttons, each its own frame:
 * between them nothing it draws may go and come back.
 */
import { describe, expect, it } from 'vitest';
import { act, waitFor } from '@testing-library/react';
import { parseServerFrame } from '@hadoku/forge-wire';
import { buttonsFrame, promptFrame, selectablesFrame } from '../../../../packages/forge-wire/src/frames.testing.ts';
import { captured, liveBoard, useLiveBoardTest } from './LiveBoard.testing.ts';
import { untilMatch } from './replay-server.ts';

useLiveBoardTest();

const notify = (raw: unknown) => parseServerFrame(raw);
const INPUT = 41;

describe('a choice of several cards, one pick at a time', () => {
  it('the pop-up, the board’s focus and every other offered card stay drawn through each pick’s frames', async () => {
    const { s, m } = await liveBoard();
    const ids = m.view!.players.find((p) => p.isViewer)!.battlefield.slice(0, 4).map((c) => c.id);
    expect(ids, 'four permanents of the viewer’s to choose from').toHaveLength(4);
    const ask = 'Select 3 permanents to sacrifice';
    s.send(notify(selectablesFrame(ids, 3, 3)), INPUT);
    s.send(notify(promptFrame(ask)), INPUT);
    s.send(notify(buttonsFrame({ enable1: false, enable2: false })), INPUT);
    const drawn = () => ({
      popup: document.querySelector('[data-testid="live-selection-host"]') !== null,
      focus: document.querySelector('.board[data-focus]') !== null,
      offered: ids.filter((id) => document.querySelector(`[data-board-card="${id}"][data-selectable]`) !== null),
    });
    await waitFor(() => expect(drawn()).toEqual({ popup: true, focus: true, offered: ids }));

    const seen: { after: string; popup: boolean; focus: boolean; offered: number[] }[] = [];
    const look = (after: string) => seen.push({ after, ...drawn() });
    for (const [n, picked] of ids.slice(0, 2).entries()) {
      act(() => void captured.interaction!.onSelectCard(picked));
      look(`press ${n + 1}`);
      // Forge's answer, as it sends it: the offer again, then the prompt, then the buttons, each its own frame.
      const replies = m.stats.applied;
      s.send(notify(selectablesFrame(ids, 3, 3)), INPUT);
      await untilMatch(m, () => expect(m.stats.applied).toBe(replies + 1));
      look(`pick ${n + 1}: offer`);
      s.send(notify(promptFrame(ask)), INPUT);
      await untilMatch(m, () => expect(m.stats.applied).toBe(replies + 2));
      look(`pick ${n + 1}: prompt`);
      s.send(notify(buttonsFrame({ enable1: false, enable2: false })), INPUT);
      await untilMatch(m, () => expect(m.stats.applied).toBe(replies + 3));
      look(`pick ${n + 1}: buttons`);
    }
    for (const step of seen) {
      expect(step.popup, `${step.after}: the pop-up stays`).toBe(true);
      expect(step.focus, `${step.after}: the board stays in focus`).toBe(true);
    }
    // The card just pressed is dark until Forge answers; every other one stays ringed throughout.
    for (const step of seen.filter((x) => x.after.includes(':'))) expect(step.offered, `${step.after}: every card still offered`).toEqual(ids);
  });
});
