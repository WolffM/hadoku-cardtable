/*
 * A game's key map: the actions a key can take, the keys each one answers to, and the player's own
 * choice of them, saved as a preference (`Settings.tsx`'s `KeySettings`).
 *
 * A key is named as a chord: its modifiers, then the key itself (`Ctrl+Z`, `Space`, `Enter`, `Shift+A`).
 * One chord takes one action: binding it to an action takes it from any other that had it.
 */

/** One thing a key can do, and the keys it answers to until the player chooses. */
export interface KeyAction<Id extends string = string> {
  readonly id: Id;
  readonly label: string;
  readonly keys: readonly string[];
}

/** Each action's keys. */
export type KeyMap<Id extends string = string> = Readonly<Record<Id, readonly string[]>>;

/** Keys that are only ever a chord's modifier, or no key at all. */
const NOT_A_KEY: ReadonlySet<string> = new Set(['Control', 'Shift', 'Alt', 'AltGraph', 'Meta', 'OS', 'CapsLock', 'NumLock', 'ScrollLock', 'Fn', 'Dead', 'Process', 'Unidentified']);

/** The chord a key press makes, or null for a press of a modifier alone. */
export function chordOf(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>): string | null {
  if (event.key === '' || NOT_A_KEY.has(event.key)) return null;
  const key = event.key === ' ' ? 'Space' : event.key.length === 1 ? event.key.toUpperCase() : event.key;
  const held = [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Meta'].filter((m): m is string => m !== false);
  return [...held, key].join('+');
}

/** Each action's defaults. */
export function defaultKeys<Id extends string>(actions: readonly KeyAction<Id>[]): KeyMap<Id> {
  return Object.fromEntries(actions.map((a) => [a.id, a.keys])) as KeyMap<Id>;
}

/**
 * The key map a saved preference makes: each action the player chose keys for takes them, every other its
 * defaults. Anything else saved (a retired action, a value that is no list of keys) is ignored, and a chord
 * two actions claim stays with the first.
 */
export function keyMapOf<Id extends string>(actions: readonly KeyAction<Id>[], saved: unknown): KeyMap<Id> {
  const chosen = typeof saved === 'object' && saved !== null ? (saved as Record<string, unknown>) : {};
  const taken = new Set<string>();
  const map = {} as Record<Id, readonly string[]>;
  for (const action of actions) {
    const own = chosen[action.id];
    const keys = Array.isArray(own) && own.every((k) => typeof k === 'string' && k !== '') ? (own as string[]) : action.keys;
    const free = [...new Set(keys)].filter((k) => !taken.has(k));
    for (const k of free) taken.add(k);
    map[action.id] = free;
  }
  return map;
}

/** The action `chord` takes in `map`, or null. */
export function actionOf<Id extends string>(map: KeyMap<Id>, chord: string): Id | null {
  for (const [id, keys] of Object.entries(map) as [Id, readonly string[]][]) {
    if (keys.includes(chord)) return id;
  }
  return null;
}

/** `map` with `id` answering to `chord` alone (or to nothing, for null), and no other action answering to it. */
export function rebind<Id extends string>(map: KeyMap<Id>, id: NoInfer<Id>, chord: string | null): KeyMap<Id> {
  const next = { ...map } as Record<Id, readonly string[]>;
  for (const other of Object.keys(next) as Id[]) next[other] = next[other].filter((k) => k !== chord);
  next[id] = chord === null ? [] : [chord];
  return next;
}
