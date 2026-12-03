import { describe, expect, it } from 'vitest';

import { parseServerFrame } from './envelope.ts';
import { buttonsFrame, deltaFrame, highlightFrame, phaseDelta, promptFrame, selectablesFrame, weaklyFrame } from './frames.testing.ts';
import { DELTA_TYPE, deltaKey } from './state.ts';

describe('the notify frame kit builds frames the wire accepts', () => {
  it('promptFrame speaks to player 0 about no card unless told otherwise', () => {
    expect(parseServerFrame(promptFrame('Play a spell'))).toEqual({
      kind: 'notify',
      method: 'showPromptMessage',
      player: { kind: 'player', id: 0 },
      message: 'Play a spell',
      card: null,
    });
    expect(parseServerFrame(promptFrame('Pay', { player: 1, card: 67 }))).toMatchObject({ player: { kind: 'player', id: 1 }, card: { kind: 'card', id: 67 } });
  });

  it("buttonsFrame is player 0's OK / Cancel bar, both enabled, OK focused, unless told otherwise", () => {
    expect(parseServerFrame(buttonsFrame())).toEqual({
      kind: 'notify',
      method: 'updateButtons',
      owner: { kind: 'player', id: 0 },
      label1: 'OK',
      label2: 'Cancel',
      enable1: true,
      enable2: true,
      focus1: true,
    });
    expect(parseServerFrame(buttonsFrame({ owner: 1, label1: 'Auto', enable1: false, enable2: false, focus1: false, manaLost: 2 }))).toEqual({
      kind: 'notify',
      method: 'updateButtons',
      owner: { kind: 'player', id: 1 },
      label1: 'Auto',
      label2: 'Cancel',
      enable1: false,
      enable2: false,
      focus1: false,
      manaLost: 2,
    });
  });

  it('selectablesFrame and weaklyFrame carry card refs', () => {
    expect(parseServerFrame(selectablesFrame([5, 6], 1, 2))).toEqual({
      kind: 'notify',
      method: 'setSelectables',
      cards: [{ kind: 'card', id: 5 }, { kind: 'card', id: 6 }],
      min: 1,
      max: 2,
    });
    expect(parseServerFrame(weaklyFrame([5]))).toEqual({ kind: 'notify', method: 'setWeaklySelectable', cards: [{ kind: 'card', id: 5 }] });
    expect(parseServerFrame(weaklyFrame([5, 6], [6]))).toEqual({
      kind: 'notify',
      method: 'setWeaklySelectable',
      cards: [{ kind: 'card', id: 5 }, { kind: 'card', id: 6 }],
      manaOnly: [{ kind: 'card', id: 6 }],
    });
  });

  it('highlightFrame marks cards, or players when asked', () => {
    expect(parseServerFrame(highlightFrame([5], true))).toEqual({ kind: 'notify', method: 'setHighlighted', entities: [{ kind: 'card', id: 5 }], on: true });
    expect(parseServerFrame(highlightFrame([1], false, 'player'))).toEqual({ kind: 'notify', method: 'setHighlighted', entities: [{ kind: 'player', id: 1 }], on: false });
  });

  it('deltaFrame is one applyDelta packet with no checksum and no events', () => {
    const key = deltaKey(DELTA_TYPE.card, 5);
    const frame = parseServerFrame(deltaFrame(28, { [key]: { _type: DELTA_TYPE.card, _id: 5, Tapped: { t: 'bool', v: true } } }));
    expect(frame).toEqual({
      kind: 'notify',
      method: 'applyDelta',
      payload: {
        packet: {
          seq: 28,
          checksum: 0,
          checksumProperties: [],
          newObjects: {},
          objectDeltas: { [key]: { _type: DELTA_TYPE.card, _id: 5, Tapped: { t: 'bool', v: true } } },
          events: [],
        },
      },
    });
    const born = parseServerFrame(deltaFrame(29, {}, { [key]: { _type: DELTA_TYPE.card, _id: 5, Tapped: { t: 'bool', v: false } } }));
    expect(born).toMatchObject({ payload: { packet: { seq: 29, newObjects: { [key]: { _type: DELTA_TYPE.card, _id: 5, Tapped: { t: 'bool', v: false } } } } } });
  });

  it("phaseDelta moves the game's phase and whose turn it is", () => {
    const game = deltaKey(DELTA_TYPE.game, 1);
    expect(parseServerFrame(phaseDelta(30, 'MAIN1', 1))).toMatchObject({
      payload: {
        packet: {
          seq: 30,
          objectDeltas: {
            [game]: { _type: DELTA_TYPE.game, _id: 1, Phase: { t: 'enum', c: 'forge.game.phase.PhaseType', v: 'MAIN1' }, PlayerTurn: { t: 'int', v: 1 } },
          },
        },
      },
    });
  });
});
