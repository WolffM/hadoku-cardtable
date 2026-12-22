/*
 * Put our own art on every token nobody printed that has a framed picture waiting.
 *
 *   scripts/art/token-art.sh                       frame what arrived, then this
 *   node games/magic/packages/carddata/src/cli/token-art.ts --framed <dir> [--dry-run]
 *
 * A picture is `<framed>/<script>.jpg`, a token face `scripts/art/frame-tokens.py` drew, named by the
 * token's Forge script (`banana.jpg`). Each is uploaded to `cdn.hadoku.me` and becomes the
 * `art-manifest.json` row naming that token: `"<id>": { "source": "cdn", "key": "<sha>.jpg",
 * "token": "t:banana" }`. Scryfall has no id for such a token, so the first upload mints one
 * (a random UUID, the shape `/api/art/<id>` takes) and every later one reuses it: a new picture for
 * the same token changes its row's key and nothing else, the one-line repoint every card gets.
 *
 * A token the art table already holds a printing of (`t:<script>` in `art-ids.json`) is skipped: its
 * printing is drawn before any row of ours. A script the token index does not know is refused.
 * Commit the manifest afterwards; the server reads it at boot (`play/art-ids.ts`).
 */

import { randomUUID } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CdnError } from '@wolffm/cdn-client';
import { isCdnKey, ownTokenArt, type ArtEntry, type ArtManifestFile } from '../art/index.ts';
import { cdnClient, NO_CREDENTIAL } from './upload-art.ts';

const PLAY_DIR = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..', 'server', 'src', 'play');
const SCRIPT = /^[a-z0-9_]+$/;

interface Options {
  framed: string;
  manifestPath: string;
  dryRun: boolean;
}

function flagValue(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
}

function parseArgs(args: readonly string[]): Options {
  return {
    framed: resolve(flagValue(args, '--framed') ?? join(homedir(), '.local', 'share', 'cardtable', 'token-art', 'framed')),
    manifestPath: resolve(flagValue(args, '--manifest') ?? join(PLAY_DIR, 'art-manifest.json')),
    dryRun: args.includes('--dry-run'),
  };
}

/** The manifest as it is committed: rows sorted by id, so a run that changes one row diffs as one row. */
export function manifestText(file: ArtManifestFile): string {
  const entries = Object.fromEntries(Object.entries(file.entries).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return `${JSON.stringify({ ...file, entries }, null, 2)}\n`;
}

/** What to do with each framed picture: the scripts to upload, and why each other file is not. */
export function plan(files: readonly string[], known: ReadonlySet<string>, printed: ReadonlySet<string>): { scripts: string[]; skipped: string[] } {
  const scripts: string[] = [];
  const skipped: string[] = [];
  for (const file of [...files].sort()) {
    if (!file.endsWith('.jpg')) continue;
    const script = file.slice(0, -'.jpg'.length);
    if (!SCRIPT.test(script) || !known.has(script)) skipped.push(`${file}: no tokenscript named ${script}`);
    else if (printed.has(`t:${script}`)) skipped.push(`${file}: t:${script} has a printing of its own`);
    else scripts.push(script);
  }
  return { scripts, skipped };
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const index = JSON.parse(await readFile(join(PLAY_DIR, 'token-index.json'), 'utf8')) as { tokens: Record<string, unknown> };
  const table = JSON.parse(await readFile(join(PLAY_DIR, 'art-ids.json'), 'utf8')) as { ids: Record<string, string> };
  const printed = new Set(Object.keys(table.ids).filter((key) => key.startsWith('t:')).map((key) => key.split('|')[0]!));
  const manifest = JSON.parse(await readFile(options.manifestPath, 'utf8')) as ArtManifestFile;
  const own = ownTokenArt(manifest.entries);

  const { scripts, skipped } = plan(await readdir(options.framed), new Set(Object.keys(index.tokens)), printed);
  for (const line of skipped) console.log(`skip ${line}`);
  console.log(`token-art: ${scripts.length} picture(s) in ${options.framed}; ${own.size} token(s) already have a row in ${options.manifestPath}`);
  if (options.dryRun || scripts.length === 0) return;

  const cdn = await cdnClient();
  if (cdn === null) {
    console.error(NO_CREDENTIAL);
    process.exit(1);
  }
  const entries: Record<string, ArtEntry> = { ...manifest.entries };
  let changed = 0;
  let failed = 0;
  for (const script of scripts) {
    const token = `t:${script}`;
    const bytes = await readFile(join(options.framed, `${script}.jpg`));
    try {
      const { key } = await cdn.client.upload(new Blob([bytes], { type: 'image/jpeg' }));
      if (!isCdnKey(key)) throw new Error(`upload returned ${JSON.stringify(key)}, not a CDN key`);
      const id = own.get(token) ?? randomUUID();
      if (entries[id]?.key !== key) changed++;
      entries[id] = { source: 'cdn', key, token };
      console.log(`${token} -> ${id} ${key}`);
    } catch (err) {
      failed++;
      console.error(`${token}: ${err instanceof CdnError ? `${err.reason}: ` : ''}${(err as Error).message}`);
      if (err instanceof CdnError && (err.reason === 'unauthenticated' || err.reason === 'forbidden')) break;
    }
  }
  await writeFile(options.manifestPath, manifestText({ ...manifest, entries }), 'utf8');
  console.log(`token-art: ${changed} row(s) new or repointed, ${failed} failed; commit ${options.manifestPath}`);
  if (failed > 0) process.exit(1);
}

if (import.meta.main) await main();
