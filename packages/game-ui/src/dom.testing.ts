/* Reading a DOM a test renders. */

/**
 * `el`, or a throw while it is not drawn yet: what a `waitFor` callback returns, so the wait goes on
 * until the element is there. A bare `querySelector(…)!` never throws (the `!` only quiets the type
 * checker), so a `waitFor` around it returns at once, with `null` whenever the element is a frame late.
 */
export function drawn<T extends Element>(el: T | null | undefined, what = 'the element'): T {
  if (el === null || el === undefined) throw new Error(`${what} is not drawn yet`);
  return el;
}
