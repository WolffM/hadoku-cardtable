/*
 * Regenerate `src/flavor-names.generated.ts` from Forge's card scripts, as `gen-set-codes.ts` does its
 * table: committed, re-derived when Forge is updated, then read as a `git diff`.
 *
 *   node src/cli/gen-flavor-names.ts --cardsfolder=<path to forge-gui/res/cardsfolder>
 *
 * A Universes Within printing (`Through the Omenpaths`, `om1`) carries a second name: Forge's cube lists
 * write it (`Ademi of the Silkchutes|OM1`), Scryfall names the card (`Spectacular Spider-Man`), and
 * Forge's script pairs them, one `Variant:UniversesWithin:FlavorName:` line under each face's `Name:`.
 */

import { readdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';

const FLAVOR = 'Variant:UniversesWithin:FlavorName:';

async function scriptsUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await scriptsUnder(path)));
    else if (entry.name.endsWith('.txt')) out.push(path);
  }
  return out.sort();
}

async function main(): Promise<number> {
  const arg = process.argv.slice(2).find((a) => a.startsWith('--cardsfolder='));
  if (arg === undefined) {
    console.error('Usage: gen-flavor-names --cardsfolder=<forge-gui/res/cardsfolder>');
    return 2;
  }
  const table = new Map<string, string>();
  const collisions: string[] = [];
  let scripts = 0;
  for (const path of await scriptsUnder(resolve(arg.slice('--cardsfolder='.length)))) {
    let face: string | null = null;
    let found = false;
    for (const line of (await readFile(path, 'utf8')).split(/\r?\n/).map((l) => l.trim())) {
      if (line.startsWith('Name:')) face = line.slice('Name:'.length).trim();
      if (!line.startsWith(FLAVOR) || face === null) continue;
      found = true;
      const flavor = line.slice(FLAVOR.length).trim();
      const kept = table.get(flavor);
      if (kept === undefined) table.set(flavor, face);
      else if (kept !== face) collisions.push(`${flavor}: kept ${kept}, ignored ${face}`);
    }
    if (found) scripts++;
  }
  if (table.size === 0) {
    console.error(`No flavor names found under ${arg}`);
    return 1;
  }

  const rows = [...table.keys()].sort().map((k) => `  [${JSON.stringify(k)}, ${JSON.stringify(table.get(k))}],`);
  const out = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', 'flavor-names.generated.ts');
  await writeFile(
    out,
    `/*
 * GENERATED FILE — do not edit by hand. Regenerate with:
 *   node src/cli/gen-flavor-names.ts --cardsfolder=<forge-gui/res/cardsfolder>
 *
 * Source: Forge's card scripts, one \`Variant:UniversesWithin:FlavorName:\` line under a face's \`Name:\`.
 * ${table.size} flavor names from ${scripts} scripts; ${collisions.length} collision(s), first script wins${collisions.map((c) => `\n *   ${c}`).join('')}
 *
 * Forge is GPL-3.0-or-later and so is this repo.
 */

/** A face's flavor name, as Forge's cube lists write it, to the face's own name. */
export const FORGE_FLAVOR_NAMES: ReadonlyMap<string, string> = new Map([
${rows.join('\n')}
]);
`,
    'utf8',
  );
  console.log(`Wrote ${table.size} flavor names from ${scripts} scripts to ${out} (${collisions.length} collision(s))`);
  return 0;
}

process.exitCode = await main();
