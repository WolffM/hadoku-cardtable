/*
 * Forge's notify frames as tests send them, built in one place.
 *
 * Each builder returns the raw object the bridge would put on the wire, with
 * the defaults the board's tests read as "nothing special": player 0's prompt
 * about no card, an `OK` / `Cancel` bar with both buttons live and `OK`
 * focused, a delta with no checksum and no events. A caller that needs a typed
 * `ServerFrame` parses it, which also proves it is one; `frames.test.ts` pins
 * that every builder's output parses.
 */

import { DELTA_TYPE, deltaKey } from './state.ts';

const cardRefs = (ids: readonly number[]) => ids.map((id) => ({ kind: 'card' as const, id }));

/** `showPromptMessage`: `message` for `player`, about `card` (a card id) or no card. */
export function promptFrame(message: string, { player = 0, card = null }: { player?: number; card?: number | null } = {}) {
  return {
    kind: 'notify' as const,
    method: 'showPromptMessage' as const,
    player: { kind: 'player' as const, id: player },
    message,
    card: card === null ? null : { kind: 'card' as const, id: card },
  };
}

export interface ButtonsOptions {
  readonly owner?: number;
  readonly label1?: string;
  readonly label2?: string;
  readonly enable1?: boolean;
  readonly enable2?: boolean;
  readonly focus1?: boolean;
  readonly manaLost?: number;
}

/** `updateButtons`: `owner`'s two-button bar. `manaLost` is sent only when given. */
export function buttonsFrame({ owner = 0, label1 = 'OK', label2 = 'Cancel', enable1 = true, enable2 = true, focus1 = true, manaLost }: ButtonsOptions = {}) {
  return {
    kind: 'notify' as const,
    method: 'updateButtons' as const,
    owner: { kind: 'player' as const, id: owner },
    label1,
    label2,
    enable1,
    enable2,
    focus1,
    ...(manaLost === undefined ? {} : { manaLost }),
  };
}

/** `setSelectables`: a selection of `min` to `max` of these cards. */
export function selectablesFrame(ids: readonly number[], min: number, max: number) {
  return { kind: 'notify' as const, method: 'setSelectables' as const, cards: cardRefs(ids), min, max };
}

/** `setWeaklySelectable`: the cards worth clicking, and which of them are offered only for their mana. */
export function weaklyFrame(ids: readonly number[], manaOnly?: readonly number[]) {
  return {
    kind: 'notify' as const,
    method: 'setWeaklySelectable' as const,
    cards: cardRefs(ids),
    ...(manaOnly === undefined ? {} : { manaOnly: cardRefs(manaOnly) }),
  };
}

/** `setHighlighted`: these cards (or players) marked `on`, or unmarked. */
export function highlightFrame(ids: readonly number[], on: boolean, kind: 'card' | 'player' = 'card') {
  return { kind: 'notify' as const, method: 'setHighlighted' as const, entities: ids.map((id) => ({ kind, id })), on };
}

/** `applyDelta`: packet `seq` changing `objectDeltas` and creating `newObjects`. */
export function deltaFrame(seq: number, objectDeltas: Record<string, unknown>, newObjects: Record<string, unknown> = {}) {
  return {
    kind: 'notify' as const,
    method: 'applyDelta' as const,
    payload: { packet: { seq, checksum: 0, checksumProperties: [], newObjects, objectDeltas, events: [] } },
  };
}

/** `applyDelta`: the game moving to `phase` (a `PhaseType` name) on player `turn`'s turn. */
export function phaseDelta(seq: number, phase: string, turn: number) {
  return deltaFrame(seq, {
    [deltaKey(DELTA_TYPE.game, 1)]: {
      _type: DELTA_TYPE.game,
      _id: 1,
      Phase: { t: 'enum', c: 'forge.game.phase.PhaseType', v: phase },
      PlayerTurn: { t: 'int', v: turn },
    },
  });
}
