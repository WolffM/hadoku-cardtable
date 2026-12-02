/*
 * Freezes the tokenscripts' own Name/PT/Types lines into the committed index
 * the token art picker searches (`games/magic/server/src/play/token-index.json`).
 *
 * Run from the repo root with the submodule present:
 *
 *   node scripts/art/build-token-index.ts
 *
 * The tokenscripts are the authority for what a token is CALLED (Forge's own
 * `Name:` line — "Zombie Token", not Scryfall's bare "Zombie"), so the picker
 * searches a user's "zombie" against these names and shows every script whose
 * name matches: the plain 2/2, the Decayed one, the Phyrexian one, the Army.
 * Re-run when the forge pin moves; a diff is a review, not a hand-edit.
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const HERE = import.meta.dirname;
const SCRIPTS = join(HERE, '..', '..', 'forge', 'forge-gui', 'res', 'tokenscripts');
const OUT = join(HERE, '..', '..', 'games', 'magic', 'server', 'src', 'play', 'token-index.json');

interface Row {
  readonly script: string;
  readonly name: string;
  readonly pt: string;
  readonly types: string;
}

const rows: Record<string, [string, string, string]> = {};
for (const file of readdirSync(SCRIPTS).filter((f) => f.endsWith('.txt')).sort()) {
  const text = readFileSync(join(SCRIPTS, file), 'utf8');
  const name = /^Name:(.+)$/m.exec(text)?.[1]?.trim();
  if (name === undefined || name.length === 0) continue;
  const pt = /^PT:(.+)$/m.exec(text)?.[1]?.trim() ?? '';
  const types = (/^Types:(.+)$/m.exec(text)?.[1]?.trim() ?? '').replace(/^Creature\s+/, '');
  rows[file.slice(0, -'.txt'.length)] = [name, pt, types];
}

writeFileSync(OUT, JSON.stringify({
  $comment: 'GENERATED from forge/forge-gui/res/tokenscripts (the submodule pin) by scripts/art/build-token-index.ts. One row per script: the Forge Name: line verbatim, its PT: and its Types: after "Creature ". The picker searches these by name.',
  tokens: rows,
}, null, 1) + '\n');
console.log(`token-index.json: ${String(Object.keys(rows).length)} scripts`);
