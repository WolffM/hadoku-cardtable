// No imports, so the browser bundle may take it (`@hadoku/carddata/mana-tokens`): `@hadoku/deck` reads it too.

/**
 * Split a Scryfall mana cost string into the pip tokens a renderer needs.
 *
 * `"{3}{W}{W}"` -> `['3','W','W']`, `"{X}{R}"` -> `['X','R']`,
 * `"{W/U}"` -> `['W/U']`. Deliberately tokens rather than a rendered string:
 * the renderer needs the pieces. `games/magic/ui/src/components/ManaPip.tsx` turns one
 * token into one symbol, and a hybrid into Mana's two-half split — which is a
 * class per PART, so a pre-rendered `{W/U}` would have to be taken apart again.
 *
 * This used to read "we draw our own pips (no WotC symbol font, ever)". D20
 * (operator, 2026-09-27) repealed the drawing half: the symbols are Keyrune's
 * and Mana's now, third-party fonts and never WotC's own files
 * (`docs/LICENSING.md` §3.2). The token list is unaffected, and the reason for
 * it never depended on who drew the glyph.
 */
export function manaTokens(cost: string | undefined): string[] {
  if (typeof cost !== 'string') return [];
  return [...cost.matchAll(/\{([^}]+)\}/g)].map((m) => m[1] as string);
}
