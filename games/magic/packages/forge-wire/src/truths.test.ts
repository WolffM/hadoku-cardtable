import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { applyPacket, CHECKED_ACTS, INPUT_FRAMES, isPriorityPrompt, PRIORITY_PROMPT, STALE_ACT, WINDOW_FRAMES } from './truths.ts';

const BRIDGE = join(dirname(fileURLToPath(import.meta.url)), '../../../server/src/play/bridge');

/** Every source file of the bridge, as one text: a class may sit in any of them. */
const bridgeSource = (): string =>
  readdirSync(BRIDGE)
    .filter((name) => name.endsWith('.java'))
    .map((name) => readFileSync(join(BRIDGE, name), 'utf8'))
    .join('\n');

describe('the Forge truths', () => {
  it('names the window frames and the checked acts, the same sets on both sides of the wire', () => {
    expect([...WINDOW_FRAMES]).toEqual(['showPromptMessage', 'updateButtons', 'setSelectables', 'setWeaklySelectable']);
    expect([...CHECKED_ACTS]).toEqual(['selectCard', 'selectPlayer', 'selectButtonOk', 'selectButtonCancel']);
  });

  it('names the frames that show, refresh or stop an input, and every window frame is one of them', () => {
    expect([...INPUT_FRAMES]).toEqual([
      'showPromptMessage',
      'updateButtons',
      'setSelectables',
      'clearSelectables',
      'setHighlighted',
      'setWeaklySelectable',
      'clearWeaklySelectable',
    ]);
    for (const method of WINDOW_FRAMES) expect(INPUT_FRAMES.has(method), method).toBe(true);
  });

  it('STALE_ACT is the words the bridge drops a stale act with, so the two cannot drift', () => {
    expect(bridgeSource()).toContain(`"${STALE_ACT}"`);
  });

  it("knows Forge's priority prompt by its first words, with the space, and reads whose priority it is", () => {
    const prompt = 'Priority: Seat 2\nTurn: 3 (Seat 2)\nPhase: Main phase, precombat\nStack: Empty';
    expect(isPriorityPrompt(prompt)).toBe(true);
    expect(PRIORITY_PROMPT.exec(prompt)?.[1]).toBe('Seat 2');
    expect(isPriorityPrompt('Priority:Seat 2')).toBe(false);
    expect(isPriorityPrompt('Pay Mana Cost: {1}\nPriority: Seat 2')).toBe(false);
    expect(isPriorityPrompt('Keep your hand?')).toBe(false);
  });
});

describe('applyPacket', () => {
  type Obj = { _type: number; _id: number; [prop: string]: unknown };
  const card = (id: number, props: Record<string, unknown>): Obj => ({ _type: 1, _id: id, ...props });

  it('replaces a new object without its nulls, merges a delta, and a null in a delta deletes the property', () => {
    const state = new Map<string, Obj>([['1:7', card(7, { Name: 'old', Tapped: true })]]);
    applyPacket(state, { newObjects: { '1:7': card(7, { Name: 'Grizzly Bears', Sickness: null }) }, objectDeltas: {} });
    expect(state.get('1:7')).toEqual(card(7, { Name: 'Grizzly Bears' }));
    applyPacket(state, { newObjects: {}, objectDeltas: { '1:7': { _type: 1, _id: 7, Tapped: true, Name: null } } });
    expect(state.get('1:7')).toEqual(card(7, { Tapped: true }));
  });

  it('skips a delta for an object never created, and says so', () => {
    const state = new Map<string, Obj>();
    const unknown: string[] = [];
    applyPacket(state, { newObjects: {}, objectDeltas: { '1:9': { Tapped: true } } }, { onUnknownDelta: (key) => unknown.push(key) });
    expect(state.size).toBe(0);
    expect(unknown).toEqual(['1:9']);
  });

  it('touches no key skipKey refuses', () => {
    const state = new Map<string, Obj>();
    applyPacket(state, { newObjects: { _note: card(0, {}), '1:1': card(1, {}) }, objectDeltas: { _note: {} } }, { skipKey: (key) => key.startsWith('_') });
    expect([...state.keys()]).toEqual(['1:1']);
  });
});
