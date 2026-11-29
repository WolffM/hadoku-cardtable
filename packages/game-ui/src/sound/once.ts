/**
 * A one-shot cue sounds for its moment, once a page, however many times the screen that draws the moment is
 * drawn (the operator, 2026-11-28: the coin toss sounded again on going back into the match screen). A screen
 * that remembers what it sounded in its own state forgets it when it unmounts, so the memory is the page's:
 * each cue names its moment by something that outlives the screen (the match and the server's stamp, the
 * match and the frame's number), and only the first ask for a name is told to sound.
 */
const sounded = new Set<string>();

/** Whether the moment named `key` has not sounded on this page yet; asking marks it sounded. */
export function firstSounding(key: string): boolean {
  if (sounded.has(key)) return false;
  sounded.add(key);
  return true;
}

/** Tests: every moment may sound again. */
export function forgetSoundedForTests(): void {
  sounded.clear();
}
