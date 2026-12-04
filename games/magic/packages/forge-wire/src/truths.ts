/*
 * Facts about Forge's wire that the server and the browser both act on, each said once.
 */

/** The `why` of a bridge `dropped` line for an act made on an input Forge had moved past (`SeatController.java`'s `madeOnAnother`). */
export const STALE_ACT = 'made on an input Forge has moved past';

/** The frames that show a seat its window: the ones whose input an act made on them names. */
export const WINDOW_FRAMES: ReadonlySet<string> = new Set(['showPromptMessage', 'updateButtons', 'setSelectables', 'setWeaklySelectable']);

/**
 * The frames Forge sends when an input shows, refreshes or stops: "Forge spoke". The window frames are among them; the
 * browser counts what this seat spent as given back on each, and never holds one back for pacing.
 */
export const INPUT_FRAMES: ReadonlySet<string> = new Set([
  'showPromptMessage',
  'updateButtons',
  'setSelectables',
  'clearSelectables',
  'setHighlighted',
  'setWeaklySelectable',
  'clearWeaklySelectable',
]);

/** The acts the bridge checks were made on the input still open (`SeatController.java`'s `madeOnAnother`): the ones that name it. */
export const CHECKED_ACTS: ReadonlySet<string> = new Set(['selectCard', 'selectPlayer', 'selectButtonOk', 'selectButtonCancel']);

/**
 * Forge's priority status block, which opens every ordinary priority window's prompt, and whose priority it is:
 * `InputBase.getTurnPhasePriorityMessage` (`InputBase.java:130-152`), in the bridge's pinned `en-US`. Anchored at
 * the start of the message, not per line: a stack description that holds the word is not one.
 */
export const PRIORITY_PROMPT = /^Priority: ([^\n]*)/;

export function isPriorityPrompt(message: string): boolean {
  return message.startsWith('Priority: ');
}

/** A tracked object as the state channel carries it: a property bag named by its type and id. */
interface Tracked {
  _type: number;
  _id: number;
  [prop: string]: unknown;
}

export interface ApplyOptions {
  /** A key that names no object (the browser's annotation keys): neither created nor merged. */
  skipKey?: (key: string) => boolean;
  /** A delta for an object never created: skipped, as Forge logs `NOT FOUND for delta application` and moves on. */
  onUnknownDelta?: (key: string) => void;
}

/**
 * One packet onto `state`, in place, by `NetworkGuiGame.applyDelta`'s rules: `newObjects` replace (a null property
 * left out), `objectDeltas` merge, a null deletes the property, and a delta for an unknown object is skipped.
 */
export function applyPacket<O extends Tracked>(
  state: Map<string, O>,
  packet: { newObjects: Readonly<Record<string, O>>; objectDeltas: Readonly<Record<string, object>> },
  opts: ApplyOptions = {},
): void {
  for (const [key, obj] of Object.entries(packet.newObjects)) {
    if (opts.skipKey?.(key) === true) continue;
    const clean: Tracked = { _type: obj._type, _id: obj._id };
    for (const [prop, value] of Object.entries(obj)) if (value !== null) clean[prop] = value;
    state.set(key, clean as O);
  }
  for (const [key, delta] of Object.entries(packet.objectDeltas)) {
    if (opts.skipKey?.(key) === true) continue;
    const existing = state.get(key);
    if (existing === undefined) {
      opts.onUnknownDelta?.(key);
      continue;
    }
    const next: Tracked = { ...existing };
    for (const [prop, value] of Object.entries(delta)) {
      if (prop === '_type' || prop === '_id') continue;
      if (value === null) delete next[prop];
      else next[prop] = value;
    }
    state.set(key, next as O);
  }
}
